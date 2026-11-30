"""Reading docs: list, detail (backlinks, history, code links) and Markdown export."""
from __future__ import annotations

import io
import json
import re
import zipfile
from typing import Any

from . import auth, db
from .auth import Ctx, require
from .db import Conn
from .errors import ProdoxError
from .schema import links_of, parse_code_link, redact_injection, scan_injection, doc_text

LIST_COLUMNS = ("doc_id", "title", "type", "status", "trust", "owner", "version", "path", "source", "stale", "blocked",
                "confidence", "pr_ref", "updated_at")


def _hidden_statuses(ctx: Ctx) -> tuple[str, ...]:
    return ("draft",) if ctx.actor_type == "agent" else ()


_FENCE = re.compile(r"^\s*(```|~~~)")
_LINK = re.compile(r"\[([^\]]*)\]\([^)]*\)")
_SKIP_LINE = re.compile(r"^\s*(#|<|\||!\[|\[!\[)")


def _excerpt(body: str, limit: int = 180) -> str:
    """First plain paragraph of a Markdown file, for the doc cards. Never calls a model."""
    lines = body.splitlines()
    if lines and lines[0].strip() == "---":
        end = next((i for i, ln in enumerate(lines[1:], 1) if ln.strip() == "---"), None)
        lines = lines[end + 1:] if end else lines
    para: list[str] = []
    in_fence = False
    for line in lines:
        if _FENCE.match(line):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        if not line.strip() or _SKIP_LINE.match(line):
            if para:
                break
            continue
        para.append(line.strip())
    text = re.sub(r"[*_`]", "", _LINK.sub(r"\1", " ".join(para)))
    text = " ".join(text.split())
    if len(text) <= limit:
        return text
    cut = text[:limit].rsplit(" ", 1)[0] if " " in text[:limit] else text[:limit]
    return cut.rstrip(" ,;:.") + "..."


def list_docs(
    conn: Conn, ctx: Ctx, branch: str | None = None, status: str | None = None, type_: str | None = None
) -> list[dict[str, Any]]:
    require(ctx, "read")
    branch = branch or auth.get_project(conn, ctx)["default_branch"]
    sql, args = f"SELECT {', '.join(LIST_COLUMNS)}, body FROM t_docs WHERE branch = ? AND tombstoned = 0", [branch]
    if status:
        sql, args = sql + " AND status = ?", [*args, status]
    if type_:
        sql, args = sql + " AND type = ?", [*args, type_]
    hidden = _hidden_statuses(ctx)
    out = []
    for r in db.rows(conn, sql + " ORDER BY type, doc_id", args):
        if r["status"] in hidden:
            continue
        body = r.pop("body") or ""
        if ctx.actor_type == "agent":
            body = redact_injection(body)
        r["excerpt"], r["words"] = _excerpt(body), len(body.split())
        r["stale"], r["blocked"] = bool(r["stale"]), bool(r["blocked"])
        out.append(r)
    return out


def _headings(body: str) -> list[dict[str, Any]]:
    out, in_fence = [], False
    for line in body.splitlines():
        if line.lstrip().startswith("```"):
            in_fence = not in_fence
        m = None if in_fence else re.match(r"^(#{1,3})\s+(.*?)\s*#*\s*$", line)
        if m:
            text = m.group(2)
            out.append({"level": len(m.group(1)), "text": text, "slug": re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")})
    return out


def get_doc(conn: Conn, ctx: Ctx, doc_id: str, branch: str | None = None) -> dict[str, Any]:
    require(ctx, "read")
    branch = branch or auth.get_project(conn, ctx)["default_branch"]
    row = db.one(conn, "SELECT * FROM t_docs WHERE branch = ? AND doc_id = ? AND tombstoned = 0", (branch, doc_id))
    if not row or row["status"] in _hidden_statuses(ctx):
        raise ProdoxError("NOT_FOUND", f"doc {doc_id} not found")
    fm = json.loads(row["fm"])
    body = row["body"]
    flags = ["suspicious"] if scan_injection(body) else []
    if ctx.actor_type == "agent":
        body = redact_injection(body)
    code_links = []
    for target in links_of(fm)["code"]:
        path, symbol, rng = parse_code_link(target)
        code_links.append({"target": target, "path": path, "symbol": symbol, "lines": list(rng) if rng else None})
    backlinks = db.rows(
        conn,
        "SELECT l.doc_id, l.kind, d.title FROM t_links l JOIN t_docs d ON d.branch = l.branch AND d.doc_id = l.doc_id "
        "WHERE l.branch = ? AND l.target = ? AND d.tombstoned = 0 AND l.doc_id != ? ORDER BY l.doc_id",
        (branch, doc_id, doc_id),
    )
    history = db.rows(
        conn,
        "SELECT version, actor_type, actor, model, task_id, pr, commit_sha, note, created_at FROM t_doc_versions "
        "WHERE branch = ? AND doc_id = ? ORDER BY id DESC",
        (branch, doc_id),
    )
    out = {k: row[k] for k in LIST_COLUMNS}
    out.update(
        stale=bool(row["stale"]), blocked=bool(row["blocked"]), branch=branch, commit=row["commit_sha"], fm=fm,
        body=body, raw=doc_text(fm, body), headings=_headings(body), links=links_of(fm), code_links=code_links, backlinks=backlinks,
        history=history, lint=json.loads(row["lint"]), meta=json.loads(row["meta"]), flags=flags,
    )
    return out


def export_zip(conn: Conn, ctx: Ctx, branch: str | None = None) -> bytes:
    """NFR-08: everything is exportable as plain Markdown with its front matter."""
    require(ctx, "read")
    branch = branch or auth.get_project(conn, ctx)["default_branch"]
    hidden = _hidden_statuses(ctx)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for r in db.rows(conn, "SELECT path, status, fm, body FROM t_docs WHERE branch = ? AND tombstoned = 0 AND blocked = 0", (branch,)):
            if r["status"] in hidden:
                continue
            zf.writestr(r["path"], doc_text(json.loads(r["fm"]), r["body"]))
    return buf.getvalue()
