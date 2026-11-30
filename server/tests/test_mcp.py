"""MCP tools: valid and invalid input, token scoping and writes (T3-01, T3-02, T3-07)."""
from __future__ import annotations

from typing import Any

import pytest
from mcp import Client

from prodox import auth, db
from prodox.mcp_server import build_server
from prodox.schema import serialize

from conftest import World, require_approval

pytestmark = pytest.mark.anyio

TOOLS = {"search_docs", "get_doc", "get_context_pack", "list_decisions", "propose_change", "claim_task", "heartbeat_task",
         "release_task", "write_handoff", "get_answer_context"}


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


def text_of(result: Any) -> str:
    return " ".join(getattr(c, "text", "") for c in result.content)


def guide(doc_id: str) -> str:
    return serialize({"id": doc_id, "type": "guide", "title": f"Guide {doc_id}", "status": "draft", "owner": "t", "version": 1},
                     "# Guide\n\nThe okapi procedure is described here.\n")


async def test_T3_01_every_tool_with_valid_and_invalid_input(world: World) -> None:
    require_approval(world)
    async with Client(build_server(world.agent_token, world.settings.db_path)) as c:
        assert {t.name for t in (await c.list_tools()).tools} == TOOLS

        found = await c.call_tool("search_docs", {"query": "REQ-104"})
        first = found.structured_content["results"][0]
        assert not found.is_error and first["doc_id"] == "REQ-104" and first["status"] == "approved" and first["trust"] == "human"
        doc = await c.call_tool("get_doc", {"doc_id": "REQ-104"})
        assert not doc.is_error and doc.structured_content["code_links"][0]["symbol"] == "charge"
        decisions = await c.call_tool("list_decisions", {})
        assert [d["doc_id"] for d in decisions.structured_content["decisions"]] == ["ADR-001"]

        task = world.client.post(world.url("/tasks"), headers=world.h("dave"), json={"title": "Charge invoices", "requirement_ids": ["REQ-104"]}).json()["id"]
        pack = await c.call_tool("get_context_pack", {"task_id": task, "budget_tokens": 2000})
        assert not pack.is_error and "<document index=1" in pack.structured_content["rendered"]
        claim = await c.call_tool("claim_task", {"task_id": task, "paths": ["src/billing"]})
        lease = claim.structured_content["lease_id"]
        assert (await c.call_tool("heartbeat_task", {"task_id": task, "lease_id": lease})).structured_content["lease_id"] == lease
        handoff = await c.call_tool("write_handoff", {"task_id": task, "summary": "s", "done": ["a"], "next_steps": ["b"]})
        assert not handoff.is_error
        assert (await c.call_tool("release_task", {"task_id": task, "lease_id": lease})).structured_content["state"] == "open"
        proposed = await c.call_tool("propose_change", {"path": "docs/guides/GUIDE-1.md", "content": guide("GUIDE-1"), "task_id": task,
                                                        "rationale": "r", "model": "claude-test"})
        assert proposed.structured_content["state"] == "pending"

        invalid = [
            ("search_docs", {"query": "  "}, "INVALID_INPUT"), ("search_docs", {"query": "x", "k": 0}, "INVALID_INPUT"),
            ("get_doc", {"doc_id": "NOPE-1"}, "NOT_FOUND"), ("get_context_pack", {"task_id": "TASK-none"}, "NOT_FOUND"),
            ("get_context_pack", {"task_id": task, "budget_tokens": 5}, "INVALID_INPUT"),
            ("propose_change", {"path": "../evil.md", "content": guide("GUIDE-2"), "task_id": task, "rationale": "r", "model": "m"}, "INVALID_INPUT"),
            ("propose_change", {"path": "docs/guides/GUIDE-2.md", "content": "no front matter", "task_id": task, "rationale": "r", "model": "m"}, "INVALID_INPUT"),
            ("propose_change", {"path": "docs/guides/GUIDE-2.md", "content": guide("GUIDE-2"), "task_id": "TASK-none", "rationale": "r", "model": "m"}, "NOT_FOUND"),
            ("claim_task", {"task_id": "TASK-none"}, "NOT_FOUND"), ("claim_task", {"task_id": task, "paths": ["../x"]}, "INVALID_INPUT"),
            ("heartbeat_task", {"task_id": task, "lease_id": "lease_bogus"}, "LEASE_EXPIRED"),
            ("release_task", {"task_id": task, "lease_id": "lease_bogus"}, "LEASE_EXPIRED"),
            ("write_handoff", {"task_id": "TASK-none", "summary": "s", "done": [], "next_steps": []}, "NOT_FOUND"),
            ("write_handoff", {"task_id": task, "summary": " ", "done": [], "next_steps": []}, "INVALID_INPUT"),
        ]
        for name, args, code in invalid:
            r = await c.call_tool(name, args)
            assert r.is_error and f"{code}:" in text_of(r), (name, args, text_of(r))
        missing = await c.call_tool("get_doc", {})
        assert missing.is_error


async def test_T3_02_scoping_through_mcp(world: World) -> None:
    async with Client(build_server(world.agent_token, world.settings.db_path)) as c:
        other = await c.call_tool("get_doc", {"doc_id": "other:REQ-900"})
        assert other.is_error and "FORBIDDEN:" in text_of(other)
        unknown = await c.call_tool("get_doc", {"doc_id": "nowhere:REQ-900"})
        assert "FORBIDDEN:" in text_of(unknown)  # unknown projects look the same as foreign ones
        assert not (await c.call_tool("get_doc", {"doc_id": "sample:REQ-104"})).is_error
        assert "REQ-900" not in str((await c.call_tool("search_docs", {"query": "export reports REQ-900"})).structured_content)

    ro = world.client.post(world.url("/agent-tokens"), headers=world.h("alice"), json={"label": "ro", "scopes": ["read"]}).json()["token"]
    async with Client(build_server(ro, world.settings.db_path)) as c:
        assert not (await c.call_tool("search_docs", {"query": "invoice"})).is_error
        for name, args in (("propose_change", {"path": "docs/guides/G.md", "content": guide("GUIDE-3"), "task_id": "t", "rationale": "r", "model": "m"}),
                           ("claim_task", {}), ("write_handoff", {"task_id": "t", "summary": "s", "done": [], "next_steps": []})):
            r = await c.call_tool(name, args)
            assert r.is_error and "FORBIDDEN:" in text_of(r), name

    async with Client(build_server("pdx_not_a_token", world.settings.db_path)) as c:
        assert "UNAUTHENTICATED:" in text_of(await c.call_tool("search_docs", {"query": "x"}))

    conn = db.connect(world.settings)
    conn.execute("UPDATE tokens SET expires_at = 1 WHERE token_hash = ?", (auth.hash_token(world.agent_token),))
    conn.close()
    async with Client(build_server(world.agent_token, world.settings.db_path)) as c:
        assert "UNAUTHENTICATED:" in text_of(await c.call_tool("search_docs", {"query": "x"}))


async def test_T3_07_write_through_mcp_lands_as_a_pending_agent_proposal(world: World) -> None:
    require_approval(world)
    task = world.client.post(world.url("/tasks"), headers=world.h("dave"), json={"title": "Write docs"}).json()["id"]
    async with Client(build_server(world.agent_token, world.settings.db_path)) as c:
        out = await c.call_tool("propose_change", {"path": "docs/guides/GUIDE-4.md", "content": guide("GUIDE-4"), "task_id": task,
                                                   "rationale": "document okapi", "model": "claude-opus-5-5", "pr": "PR-12"})
        pid = out.structured_content["id"]
        assert not (await c.call_tool("search_docs", {"query": "okapi"})).structured_content["results"]  # nothing live yet
    proposal = world.client.get(world.url(f"/proposals/{pid}"), headers=world.h("rita")).json()
    assert proposal["actor_type"] == "agent" and proposal["model"] == "claude-opus-5-5" and proposal["task_id"] == task
    assert proposal["pr"] == "PR-12" and proposal["diff_hash"] and proposal["state"] == "pending"
    assert world.client.post(world.url(f"/proposals/{pid}/approve"), headers=world.h("rita"), json={}).status_code == 200
    async with Client(build_server(world.agent_token, world.settings.db_path)) as c:
        hit = (await c.call_tool("search_docs", {"query": "okapi procedure"})).structured_content["results"][0]
        assert hit["doc_id"] == "GUIDE-4" and hit["status"] == "approved"
