"""Connect-your-agent flow: key creation, live use tracking and disconnect."""
from __future__ import annotations

import json

import pytest

from prodox import auth, connect, db
from prodox.errors import ProdoxError

from conftest import World


def _create(world: World, who: str, client: str):
    return world.client.post(world.url("/mcp-config"), headers=world.h(who), json={"client": client})


def test_each_client_gets_a_snippet_holding_its_own_key(world: World) -> None:
    for client in ("claude", "cursor", "antigravity", "other"):
        r = _create(world, "alice", client)
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["server_name"].startswith("prodox-") and body["client"] == client
        raw = json.loads(body["snippet"])["mcpServers"][body["server_name"]]["env"]["PRODOX_TOKEN"] if body["language"] == "json" else body["snippet"]
        assert "pdx_" in raw and body["where"] and body["steps"]
    claude = _create(world, "alice", "claude").json()
    assert claude["language"] == "shell" and claude["snippet"].startswith("claude mcp add prodox-")
    assert "Command Prompt" in claude["where"]
    cursor = _create(world, "alice", "cursor").json()
    assert json.loads(cursor["snippet"])["mcpServers"][cursor["server_name"]]["type"] == "stdio"


@pytest.mark.parametrize(("platform", "separator"), [("win32", '"--"'), ("linux", "--")])
def test_claude_command_separator_works_in_every_shell(monkeypatch: pytest.MonkeyPatch, platform: str, separator: str) -> None:
    monkeypatch.setattr(connect.sys, "platform", platform)
    entry = {"command": "uv", "args": ["run"], "env": {"PRODOX_TOKEN": "t", "PRODOX_DATA_DIR": "d", "PRODOX_PROJECT": "p"}}
    assert f' {separator} "uv" run' in connect.snippet("claude", "prodox-x", entry)[1]


def test_only_people_with_token_rights_create_keys(world: World) -> None:
    assert _create(world, "victor", "cursor").status_code == 403
    assert _create(world, "agent", "cursor").status_code == 403


def test_use_is_tracked_and_disconnect_revokes(world: World) -> None:
    created = _create(world, "alice", "cursor").json()
    listed = world.client.get(world.url("/agent-connections"), headers=world.h("alice")).json()
    assert listed["can_manage"] is True
    mine = next(c for c in listed["connections"] if c["token_id"] == created["token_id"])
    assert mine["client"] == "cursor" and mine["last_used_at"] is None

    connect.touch_token(world.settings, created["token_id"], "search_docs")
    listed = world.client.get(world.url("/agent-connections"), headers=world.h("alice")).json()
    assert next(c for c in listed["connections"] if c["token_id"] == created["token_id"])["last_tool"] == "search_docs"

    assert world.client.delete(world.url(f"/agent-connections/{created['token_id']}"), headers=world.h("victor")).status_code == 403
    assert world.client.delete(world.url(f"/agent-connections/{created['token_id']}"), headers=world.h("alice")).json() == {"revoked": True}
    assert world.client.delete(world.url(f"/agent-connections/{created['token_id']}"), headers=world.h("alice")).status_code == 404
    token = json.loads(created["snippet"])["mcpServers"][created["server_name"]]["env"]["PRODOX_TOKEN"]
    conn = db.connect(world.settings)
    with pytest.raises(ProdoxError) as exc:
        auth.authenticate(conn, token)
    conn.close()
    assert exc.value.code == "UNAUTHENTICATED"


def test_expired_keys_are_not_listed(world: World) -> None:
    created = _create(world, "alice", "claude").json()
    world.clock.advance((auth.DEFAULT_AGENT_TTL_DAYS + 1) * 86400)
    listed = world.client.get(world.url("/agent-connections"), headers=world.h("alice"))
    assert created["token_id"] not in [c["token_id"] for c in listed.json()["connections"]]
