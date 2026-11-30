"""D-11 live co-editing: room admission, deterministic seeds and merging commits into open rooms."""
from __future__ import annotations

import base64

import anyio
import pytest
from fastapi.testclient import TestClient
from pycrdt import Doc, Text
from starlette.websockets import WebSocketDisconnect

from prodox import auth, collab, db
from prodox.api import create_app
from prodox.collab import Committed, LiveDoc, RoomKey

from conftest import LOCAL

DOC = "REQ-105"
RAW = "---\nid: REQ-105\ntitle: Café \U0001f600 rules\nstatus: approved\nversion: 1\n---\n# Café \U0001f600\n\nFirst line.\n\nLast line.\n"


@pytest.fixture
def live_app(world):
    app = create_app(world.settings)
    hub = collab.install(app, world.settings)
    with TestClient(app, base_url=LOCAL) as client:
        yield client, hub


def _token_id(world, who: str) -> str:
    conn = db.connect(world.settings)
    try:
        return auth.authenticate(conn, world.agent_token if who == "agent" else world.tokens[who]).id
    finally:
        conn.close()


def _ws_url(world, ticket: str, seed: str, doc_id: str = DOC) -> str:
    # Starlette's websocket_connect ignores base_url (it defaults to ws://testserver), so name the local host here.
    return f"ws://127.0.0.1/api/collab/{world.sample}/{doc_id}?branch=main&ticket={ticket}&seed={seed}"


def _close_code(client: TestClient, url: str) -> int:
    with client.websocket_connect(url) as ws:
        with pytest.raises(WebSocketDisconnect) as exc:
            ws.receive_bytes()
    return exc.value.code


def _ticket(client: TestClient, world, who: str = "dave") -> dict[str, str]:
    r = client.post(world.url(f"/collab/{DOC}/ticket"), json={"branch": "main"}, headers=world.h(who))
    assert r.status_code == 200, r.text
    return r.json()


def test_d11_room_admission(world, live_app) -> None:
    client, hub = live_app
    good = _ticket(client, world)
    assert good["ws_url_path"] == f"/api/collab/{world.sample}/{DOC}"
    for who in ("victor", "agent"):
        assert client.post(world.url(f"/collab/{DOC}/ticket"), json={"branch": "main"}, headers=world.h(who)).status_code == 403
        forged = hub.issue_ticket(_token_id(world, who), world.sample, "main", DOC)
        assert _close_code(client, _ws_url(world, forged, good["seed"])) == 4403
    assert _close_code(client, _ws_url(world, good["ticket"] + "x", good["seed"])) == 4401
    other_doc = hub.issue_ticket(_token_id(world, "dave"), world.sample, "main", "REQ-104")
    assert _close_code(client, _ws_url(world, other_doc, good["seed"])) == 4401
    missing = hub.issue_ticket(_token_id(world, "dave"), world.sample, "main", "REQ-999")
    assert _close_code(client, _ws_url(world, missing, good["seed"], "REQ-999")) == 4404
    assert _close_code(client, _ws_url(world, good["ticket"], "1:deadbeef")) == 4409
    world.clock.advance(collab.TICKET_TTL_SECONDS + 1)
    assert _close_code(client, _ws_url(world, good["ticket"], good["seed"])) == 4401


def test_d11_live_room_saves_through_proposals(world, live_app) -> None:
    client, hub = live_app
    t = _ticket(client, world)
    raw = client.get(world.url(f"/docs/{DOC}"), headers=world.h("dave")).json()["raw"]
    assert client.post(world.url(f"/collab/{DOC}/save"), json={"branch": "main"}, headers=world.h("dave")).status_code == 409
    with client.websocket_connect(_ws_url(world, t["ticket"], t["seed"])) as ws:
        assert ws.receive_bytes()[0] == 0  # y-websocket sync message
        live = next(iter(hub.live.values()))
        r = client.post(world.url(f"/collab/{DOC}/save"), json={"branch": "main", "rationale": "live"}, headers=world.h("dave"))
        assert r.status_code == 200, r.text
        assert set(live.snapshots) == {r.json()["id"]}
        assert _ticket(client, world)["seed"] == live.seed_key
    assert not hub.live  # the last editor left: the room is gone
    prop = client.get(world.url(f"/proposals/{r.json()['id']}"), headers=world.h("rita")).json()
    assert prop["content"] == raw


def test_save_commits_text_the_socket_has_not_relayed_yet(world, live_app) -> None:
    client, hub = live_app
    t = _ticket(client, world)
    with client.websocket_connect(_ws_url(world, t["ticket"], t["seed"])) as ws:
        ws.receive_bytes()
        live = next(iter(hub.live.values()))
        browser = Doc()
        browser.apply_update(live.room.ydoc.get_update())
        text = browser.get("content", type=Text)
        before = str(text)
        anchor = before.index("5 seconds") + len("5 seconds")
        collab.apply_edits(browser, text, before, [(anchor, anchor, " Typed just before Save.")])
        body = {"branch": "main", "update": base64.b64encode(browser.get_update()).decode()}
        r = client.post(world.url(f"/collab/{DOC}/save"), json=body, headers=world.h("dave"))
        assert r.status_code == 200, r.text
        prop = client.get(world.url(f"/proposals/{r.json()['id']}"), headers=world.h("rita")).json()
        assert "5 seconds Typed just before Save." in prop["content"]
        for bad in ("not base64!", base64.b64encode(b"\xff\xfe garbage").decode()):
            assert client.post(world.url(f"/collab/{DOC}/save"), json={"branch": "main", "update": bad},
                               headers=world.h("dave")).status_code == 422


def test_admit_crash_closes_with_1011(world, live_app, monkeypatch: pytest.MonkeyPatch) -> None:
    client, hub = live_app
    t = _ticket(client, world)

    async def boom(*args, **kwargs):
        raise RuntimeError("disk exploded")

    monkeypatch.setattr(hub, "admit", boom)
    assert _close_code(client, _ws_url(world, t["ticket"], t["seed"])) == 1011


def _client(live: LiveDoc) -> Doc:
    doc = Doc()
    doc.apply_update(live.room.ydoc.get_update())
    return doc


def _type(doc: Doc, live: LiveDoc, anchor: str, insert: str) -> None:
    """A person types `insert` after `anchor` in their editor; the update reaches the room."""
    text = doc.get("content", type=Text)
    before = str(text)
    collab.apply_edits(doc, text, before, [(before.index(anchor) + len(anchor),) * 2 + (insert,)])
    live.room.ydoc.apply_update(doc.get_update(live.room.ydoc.get_state()))


def _bump(raw: str, version: int) -> str:
    return raw.replace("version: 1", f"version: {version}")


def test_d11_seed_is_deterministic_and_reconnect_does_not_duplicate() -> None:
    async def main() -> None:
        key = RoomKey("acme", "p_1", "main", DOC)
        committed = Committed(RAW, 1, "docs/requirements/REQ-105.md")
        assert collab.seed_update(key.name, committed.seed_key, RAW) == collab.seed_update(key.name, committed.seed_key, RAW)
        first = LiveDoc(key, committed)
        client = _client(first)
        _type(client, first, "First line.", "\nTyped offline.")
        second = LiveDoc(key, committed)  # room closed and reopened at the same version
        second.room.ydoc.apply_update(client.get_update())
        assert second.text() == RAW.replace("First line.", "First line.\nTyped offline.")

    anyio.run(main)


def test_d11_external_commit_merges_with_live_edits() -> None:
    async def main() -> None:
        live = LiveDoc(RoomKey("acme", "p_1", "main", DOC), Committed(RAW, 1, "docs/requirements/REQ-105.md"))
        rita = _client(live)
        _type(rita, live, "Last line.", "\nRita typed this.")
        agent_raw = _bump(RAW, 2).replace("# Café \U0001f600\n", "# Café \U0001f600\n\nAgent é line.\n")
        await live.merge_committed(Committed(agent_raw, 2, "docs/requirements/REQ-105.md"), {})
        text = live.text()
        assert text == agent_raw.replace("Last line.", "Last line.\nRita typed this.")
        rita.apply_update(live.room.ydoc.get_update(rita.get_state()))
        assert str(rita.get("content", type=Text)) == text
        await live.merge_committed(Committed(agent_raw, 2, "docs/requirements/REQ-105.md"), {})  # same commit again
        assert live.text() == text

    anyio.run(main)


def test_d11_approved_room_snapshot_is_not_duplicated() -> None:
    async def main() -> None:
        live = LiveDoc(RoomKey("acme", "p_1", "main", DOC), Committed(RAW, 1, "docs/requirements/REQ-105.md"))
        dave = _client(live)
        _type(dave, live, "First line.", " Dave \U0001f600 edit.")
        live.snapshots["prop_1"] = live.room.ydoc.get_update()
        live.snapshots["prop_2"] = live.room.ydoc.get_update()
        _type(dave, live, "Last line.", "\nAfter saving.")  # typing continues while the proposal is reviewed
        saved = RAW.replace("First line.", "First line. Dave \U0001f600 edit.")
        approved = _bump(saved, 2)
        await live.merge_committed(Committed(approved, 2, "docs/requirements/REQ-105.md"), {"prop_1": "approved", "prop_2": "rejected"})
        assert live.snapshots == {}
        assert live.text() == approved.replace("Last line.", "Last line.\nAfter saving.")

    anyio.run(main)
