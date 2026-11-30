"""MCP server (stdio). One instance per token: every tool re-authenticates the token and reuses the same
service functions as the REST API, so roles and tenant isolation are enforced identically (Contract)."""
from __future__ import annotations

import logging
import os
import sys
from pathlib import Path
from typing import Any, Callable

from mcp.server import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

from . import agents, ai, auth, connect, db, docs, search
from .auth import Ctx, TokenRow
from .config import Settings
from .db import Conn
from .errors import ProdoxError

log = logging.getLogger("prodox.mcp")


def build_server(token: str, db_path: str | Path, project_id: str | None = None) -> MCPServer:
    settings = Settings.from_env()
    settings.data_dir = Path(db_path).parent
    mcp = MCPServer("prodox")

    def run(fn: Callable[[Conn, Ctx, TokenRow], Any], project_ref: str | None = None, tool: str = "") -> Any:
        conn = db.connect(settings)
        try:
            tok = auth.authenticate(conn, token)
            connect.touch_token(settings, tok.id, tool)
            pid = project_id or tok.project_id
            if project_ref:
                pid = _project_by_name(conn, tok, project_ref)
            if not pid:
                raise ProdoxError("INVALID_INPUT", "this token is not bound to a project; set PRODOX_PROJECT")
            ctx = auth.resolve_ctx(conn, tok, pid)
            db.set_tenant(conn, ctx.org_id, ctx.project_id)
            return fn(conn, ctx, tok)
        except ProdoxError as exc:
            raise ToolError(str(exc)) from None
        finally:
            conn.close()

    @mcp.tool()
    def search_docs(query: str, branch: str | None = None, k: int = 8, type: str | None = None,
                    path_prefix: str | None = None, tags: list[str] | None = None, audience: list[str] | None = None,
                    language: str | None = None, version: list[str] | None = None) -> dict[str, Any]:
        """Search the project's documents. Results carry status, trust, staleness, the source path, the heading path, parent/child sections, links and a citation. Optional filters (ANDed): doc type, path prefix, tags, audience, language, product version."""
        def go(conn: Conn, ctx: Ctx, _: TokenRow) -> dict[str, Any]:
            auth.require(ctx, "read")
            if not query.strip() or not 1 <= k <= 50:
                raise ProdoxError("INVALID_INPUT", "query is required and k must be between 1 and 50")
            b = branch or auth.get_project(conn, ctx)["default_branch"]
            filters = search.SearchFilters(type, path_prefix, None, tags, audience, language, version)
            return {"branch": b, "results": search.search(conn, ctx, query, b, k, filters=filters)}
        return run(go, tool="search_docs")

    @mcp.tool()
    def get_answer_context(question: str, k: int = 6, budget_tokens: int = 3000, branch: str | None = None,
                           type: str | None = None, path_prefix: str | None = None, tags: list[str] | None = None,
                           audience: list[str] | None = None, language: str | None = None,
                           version: list[str] | None = None) -> dict[str, Any]:
        """Cited, structure-aware context for YOUR LLM to answer from; cite as [n]."""
        def go(conn: Conn, ctx: Ctx, _: TokenRow) -> dict[str, Any]:
            auth.require(ctx, "read")
            if not question.strip() or not 1 <= k <= 20 or not 200 <= budget_tokens <= 100_000:
                raise ProdoxError("INVALID_INPUT", "question is required, k must be 1-20 and budget_tokens 200-100000")
            b = branch or auth.get_project(conn, ctx)["default_branch"]
            filters = search.SearchFilters(type, path_prefix, None, tags, audience, language, version)
            return search.section_pack(conn, ctx, question, b, k, budget_tokens, filters)
        return run(go, tool="get_answer_context")

    @mcp.tool()
    def get_doc(doc_id: str, branch: str | None = None) -> dict[str, Any]:
        """Read one document. Use `project:DOC-ID` for a document of another project you may have access to."""
        project_ref, _, bare = doc_id.rpartition(":")
        return run(lambda conn, ctx, _: docs.get_doc(conn, ctx, bare, branch), project_ref or None, tool="get_doc")

    @mcp.tool()
    def get_context_pack(task_id: str, budget_tokens: int = 4000, branch: str | None = None) -> dict[str, Any]:
        """Task, latest handoff, requirements, linked decisions, contracts, conventions and related docs within a token budget."""
        def go(conn: Conn, ctx: Ctx, _: TokenRow) -> dict[str, Any]:
            if not 200 <= budget_tokens <= 100_000:
                raise ProdoxError("INVALID_INPUT", "budget_tokens must be between 200 and 100000")
            pack = ai.context_pack(conn, ctx, task_id, budget_tokens, branch)
            return {**pack, "rendered": ai.render_pack(pack)}
        return run(go, tool="get_context_pack")

    @mcp.tool()
    def list_decisions(status: str = "approved") -> dict[str, Any]:
        """List architecture decisions (ADRs) with their topics and status."""
        return run(lambda conn, ctx, _: {"decisions": agents.list_decisions(conn, ctx, status)}, tool="list_decisions")

    @mcp.tool()
    def propose_change(path: str, content: str, task_id: str, rationale: str, model: str,
                       doc_id: str | None = None, pr: str | None = None) -> dict[str, Any]:
        """Propose a new or changed document (full Markdown with front matter). Approved immediately unless the project requires human approval; then a human reviewer decides."""
        return run(lambda conn, ctx, _: agents.propose(
            conn, ctx, path=path, content=content, task_id=task_id, rationale=rationale, model=model, doc_id=doc_id, pr=pr), tool="propose_change")

    @mcp.tool()
    def claim_task(task_id: str | None = None, paths: list[str] | None = None) -> dict[str, Any]:
        """Claim a task (or the next open one) and receive a lease. Overlapping paths produce warnings, never blocks."""
        return run(lambda conn, ctx, _: agents.claim(conn, ctx, task_id, paths or []), tool="claim_task")

    @mcp.tool()
    def heartbeat_task(task_id: str, lease_id: str) -> dict[str, Any]:
        """Extend the lease on a claimed task."""
        return run(lambda conn, ctx, _: agents.heartbeat(conn, ctx, task_id, lease_id), tool="heartbeat_task")

    @mcp.tool()
    def release_task(task_id: str, lease_id: str) -> dict[str, Any]:
        """Release a claimed task so another agent can pick it up."""
        return run(lambda conn, ctx, _: agents.release(conn, ctx, task_id, lease_id), tool="release_task")

    @mcp.tool()
    def write_handoff(task_id: str, summary: str, done: list[str], next_steps: list[str]) -> dict[str, Any]:
        """Record what was done and what comes next so the next session can resume from the note alone."""
        return run(lambda conn, ctx, _: agents.write_handoff(conn, ctx, task_id, summary, done, next_steps), tool="write_handoff")

    return mcp


def _project_by_name(conn: Conn, tok: TokenRow, ref: str) -> str:
    row = db.one(conn, "SELECT id FROM projects WHERE org_id = ? AND (name = ? OR id = ?)", (tok.org_id, ref, ref))
    if not row:
        raise ProdoxError("FORBIDDEN", "no access to this project")  # unknown and foreign projects look the same
    return row["id"]


def main() -> None:
    logging.basicConfig(stream=sys.stderr, level=logging.INFO)  # stdout is the protocol channel
    token = os.environ.get("PRODOX_TOKEN")
    if not token:
        print("PRODOX_TOKEN is not set", file=sys.stderr)
        raise SystemExit(2)
    settings = Settings.from_env()
    build_server(token, settings.db_path, os.environ.get("PRODOX_PROJECT")).run()
