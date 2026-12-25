"""The project graph behind the brain map: one node per visible doc and the links between them. Read-only."""
from __future__ import annotations

import posixpath
import re
from collections.abc import Iterator
from typing import Any
from urllib.parse import unquote

from fastapi import APIRouter, Depends

from . import auth, db
from .auth import Ctx, get_conn, project_ctx, require
from .db import Conn
from .docs import _FENCE, _hidden_statuses
from .search import approx_tokens

router = APIRouter(prefix="/api")
P = "/projects/{pid}"
# Enough of the body's SHA-256 to recognise identical texts without sending any of them.
TEXT_KEY_LEN = 16

# `](target)` and `](<target with spaces>)`; one level of parentheses inside the target.
_LINK_TARGET = re.compile(r"\]\(\s*(?:<([^<>]+)>|([^()\s<>]+(?:\([^()\s]*\)[^()\s]*)*))")
_SCHEME = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")


def _linked_paths(body: str, path: str) -> Iterator[str]:
    """Repo paths that the relative Markdown links of a doc point to, as written outside code fences."""
    folder, in_fence = posixpath.dirname(path), False
    for line in body.splitlines():
        if _FENCE.match(line):
            in_fence = not in_fence
        elif not in_fence:
            for m in _LINK_TARGET.finditer(line):
                target = m.group(1) or m.group(2)
                if target.startswith("//") or _SCHEME.match(target):
                    continue
                target = unquote(target.partition("#")[0])
                if target:
                    base = "" if target.startswith("/") else folder
                    yield posixpath.normpath(posixpath.join(base, target.lstrip("/")))


def _unpublished(conn: Conn, ctx: Ctx) -> set[str]:
    """Docs whose latest change is saved here but not sent out yet: the rule of `github.publish_state`, for every doc at once."""
    if ctx.actor_type != "human":
        return set()
    return {r["doc_id"] for r in db.rows(
        conn, "SELECT doc_id FROM t_proposals WHERE rid IN (SELECT MAX(rid) FROM t_proposals GROUP BY doc_id) "
              "AND state = 'approved' AND pr_ref <> '' AND published_url IS NULL")}


@router.get(P + "/graph")
def project_graph(branch: str | None = None, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    require(ctx, "read")
    branch = branch or auth.get_project(conn, ctx)["default_branch"]
    hidden = _hidden_statuses(ctx)
    rows = [r for r in db.rows(
        conn, "SELECT doc_id, title, path, type, status, stale, body, body_hash FROM t_docs "
              "WHERE branch = ? AND tombstoned = 0 AND blocked = 0 ORDER BY path", (branch,)) if r["status"] not in hidden]
    unpublished = _unpublished(conn, ctx)
    nodes = [{"doc_id": r["doc_id"], "title": r["title"], "path": r["path"], "type": r["type"], "status": r["status"],
              "stale": bool(r["stale"]), "tokens": approx_tokens(r["body"]),
              "text_key": r["body_hash"][:TEXT_KEY_LEN] if r["body"].strip() else None,
              "unpublished": r["doc_id"] in unpublished} for r in rows]
    ids, by_path = {r["doc_id"] for r in rows}, {r["path"]: r["doc_id"] for r in rows}

    # A dict keeps the edges unique and in a stable order.
    edges = dict.fromkeys(
        (r["doc_id"], r["target"], r["kind"])
        for r in db.rows(conn, "SELECT doc_id, target, kind FROM t_links WHERE branch = ? AND kind != 'code' "
                               "ORDER BY doc_id, kind, target", (branch,))
        if r["doc_id"] in ids and r["target"] in ids and r["doc_id"] != r["target"])
    for r in rows:
        for path in _linked_paths(r["body"], r["path"]):
            target = by_path.get(path)
            if target and target != r["doc_id"]:
                edges[(r["doc_id"], target, "mentions")] = None
    return {"project_id": ctx.project_id, "branch": branch, "nodes": nodes,
            "edges": [{"source": s, "target": t, "kind": k} for s, t, k in edges],
            "total_tokens": sum(n["tokens"] for n in nodes)}
