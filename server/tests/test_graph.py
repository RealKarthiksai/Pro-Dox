"""The read-only project graph behind the brain map: what it shows, and what it must never show."""
from __future__ import annotations

from conftest import World, commit_change


def _graph(world: World, who: str = "victor") -> dict:
    r = world.client.get(world.url("/graph"), headers=world.h(who))
    assert r.status_code == 200, r.text
    return r.json()


def _add(world: World, doc_id: str, body: str, status: str = "approved") -> None:
    commit_change(world.sample_repo, f"docs/guides/{doc_id}.md",
                  f"---\nid: {doc_id}\ntype: guide\ntitle: Guide {doc_id}\nstatus: {status}\nowner: t\nversion: 1\n---\n{body}")
    r = world.client.post(world.url("/sync"), headers=world.h("alice"), json={})
    assert r.status_code == 200, r.text


def _ids(graph: dict) -> set[str]:
    return {n["doc_id"] for n in graph["nodes"]}


def test_graph_has_the_sample_docs_links_and_token_sizes(world: World) -> None:
    g = _graph(world)
    assert g["project_id"] == world.sample and g["branch"] == "main"
    assert "REQ-104" in _ids(g)
    assert {"source": "REQ-104", "target": "ADR-001", "kind": "decisions"} in g["edges"]
    assert all(set(n) == {"doc_id", "title", "path", "type", "status", "stale", "tokens", "text_key", "unpublished"} for n in g["nodes"])
    assert all(e["kind"] != "code" and {e["source"], e["target"]} <= _ids(g) for e in g["edges"])
    assert g["total_tokens"] == sum(n["tokens"] for n in g["nodes"]) > 0


def test_relative_body_links_become_mentions(world: World) -> None:
    _add(world, "GUIDE-060", "# Links\n\nSee [charge](../requirements/REQ-104.md#rationale), [again](/docs/requirements/REQ-104.md), "
                             "[self](GUIDE-060.md), [web](https://x.test/docs/requirements/REQ-105.md), "
                             "[host](//docs/requirements/REQ-105.md), [out](../../../../REQ-105.md) and [gone](missing.md).\n\n"
                             "```\n[sample](../requirements/REQ-105.md)\n```\n")
    _add(world, "GUIDE 061", "# Spaces\n\n[a](GUIDE%20061.md) [b](<../adr/ADR-001-idempotent-charges.md>)\n")
    edges = [e for e in _graph(world)["edges"] if e["kind"] == "mentions" and e["source"].startswith("GUIDE")]
    assert edges == [{"source": "GUIDE 061", "target": "ADR-001", "kind": "mentions"},
                     {"source": "GUIDE-060", "target": "REQ-104", "kind": "mentions"}]


def test_graph_hides_drafts_from_agents_and_blocked_docs_from_everyone(world: World) -> None:
    _add(world, "GUIDE-070", "# Draft\n\nNot ready, see [x](../requirements/REQ-104.md).\n", status="draft")
    _add(world, "GUIDE-071", "# Leaky\n\nThe key is " + "AKIA" + "ABCDEFGHIJKLMNOP\n")
    human, agent = _graph(world), _graph(world, "agent")
    assert "GUIDE-070" in _ids(human) and "GUIDE-070" not in _ids(agent)
    assert all("GUIDE-070" not in (e["source"], e["target"]) for e in agent["edges"])
    assert "GUIDE-071" not in _ids(human) | _ids(agent)


def test_equal_texts_share_a_key_and_blank_ones_have_none(world: World) -> None:
    _add(world, "GUIDE-080", "# Setup\n\nRun it.\n")
    _add(world, "GUIDE-081", "# Setup\n\nRun it.\n")
    _add(world, "GUIDE-082", "# Setup\n\nRun it twice.\n")
    _add(world, "GUIDE-083", "\n  \n")
    keys = {n["doc_id"]: n["text_key"] for n in _graph(world, "agent")["nodes"]}
    assert keys["GUIDE-080"] == keys["GUIDE-081"] != keys["GUIDE-082"]
    assert len(keys["GUIDE-080"]) == 16 and keys["GUIDE-083"] is None


def test_unpublished_marks_saved_changes_for_people_only(world: World) -> None:
    doc = world.client.get(world.url("/docs/REQ-104"), headers=world.h("alice")).json()
    saved = world.client.post(world.url("/proposals"), headers=world.h("alice"),
                              json={"path": doc["path"], "content": doc["raw"] + "\nOne more line.\n", "doc_id": "REQ-104"}).json()
    assert saved["state"] == "approved", saved
    unpublished = {n["doc_id"] for n in _graph(world, "alice")["nodes"] if n["unpublished"]}
    assert unpublished == {"REQ-104"}
    assert not any(n["unpublished"] for n in _graph(world, "agent")["nodes"])


def test_graph_needs_access_to_the_project(world: World) -> None:
    assert world.client.get(world.url("/graph", "other"), headers=world.h("victor")).status_code == 403
    assert world.client.get(world.url("/graph", "other"), headers=world.h("agent")).status_code == 403
    assert world.client.get(world.url("/graph")).status_code == 401


def test_me_projects_tell_the_client_what_it_needs_for_the_home_page(world: World) -> None:
    projects = {who: world.client.get("/api/me", headers=world.h(who)).json()["projects"][0] for who in ("alice", "victor")}
    assert {"github_repo", "doc_scope"} <= set(projects["alice"])
    assert projects["alice"]["can"] == {"propose": True} and projects["victor"]["can"] == {"propose": False}
