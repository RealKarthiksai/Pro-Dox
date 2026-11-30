"""Agent workflow: proposals with provenance, human approval, tasks, leases, locks, handoffs, decisions."""
from __future__ import annotations

import difflib
import fnmatch
import hashlib
import json
from typing import Any

import numpy as np

from . import auth, db, ingest, search
from .auth import Ctx, require
from .db import Conn
from .errors import ProdoxError
from .gitio import GitError, LocalGit, safe_relpath
from .schema import (
    FrontMatterError, can_transition, canonicalize, lint_doc, links_of, scan_secrets, doc_text, parse_doc,
)

DUPLICATE_THRESHOLD = 0.90
CONFLICT_COSINE = 0.55
CONFLICT_MARGIN = 0.10
MAX_CONTENT_CHARS = 200_000
TRUST_STATUSES = ("agent_proposed", "unverified")


def _loads(value: str | None, default: Any) -> Any:
    return json.loads(value) if value else default


def _task_dict(row: dict[str, Any], now: float) -> dict[str, Any]:
    return {
        "id": row["id"], "title": row["title"], "kind": row["kind"], "state": row["state"],
        "requirement_ids": _loads(row["requirement_ids"], []), "doc_id": row["doc_id"],
        "paths": _loads(row["paths"], []), "holder": row["holder"], "lease_id": row["lease_id"],
        "lease_expires_at": row["lease_expires_at"],
        "lease_active": row["state"] == "claimed" and (row["lease_expires_at"] or 0) >= now,
        "created_at": row["created_at"],
    }


# ---- tasks and leases --------------------------------------------------------

def create_task(
    conn: Conn, ctx: Ctx, title: str, requirement_ids: list[str] | None = None, doc_id: str | None = None,
    paths: list[str] | None = None, kind: str = "manual",
) -> dict[str, Any]:
    require(ctx, "propose")
    if not title.strip():
        raise ProdoxError("INVALID_INPUT", "title is required")
    task_id = db.new_id("TASK-")
    conn.execute(
        "INSERT INTO tasks(id, org_id, project_id, title, kind, requirement_ids, doc_id, paths, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
        (task_id, ctx.org_id, ctx.project_id, title.strip(), kind, json.dumps(requirement_ids or []), doc_id,
         json.dumps(paths or []), conn.settings.now_iso()),
    )
    db.audit(conn, ctx, "create_task", task_id, {"title": title})
    return get_task(conn, ctx, task_id)


def get_task(conn: Conn, ctx: Ctx, task_id: str) -> dict[str, Any]:
    require(ctx, "read")
    row = db.one(conn, "SELECT * FROM t_tasks WHERE id = ?", (task_id,))
    if not row:
        raise ProdoxError("NOT_FOUND", f"task {task_id} not found")
    return _task_dict(row, conn.settings.clock())


def list_tasks(conn: Conn, ctx: Ctx, state: str | None = None) -> list[dict[str, Any]]:
    require(ctx, "read")
    sql, args = "SELECT * FROM t_tasks", []
    if state:
        sql, args = sql + " WHERE state = ?", [state]
    now = conn.settings.clock()
    return [_task_dict(r, now) for r in db.rows(conn, sql + " ORDER BY rid", args)]


def _lock_path(path: str) -> str:
    cleaned = path.replace("\\", "/").strip()
    if not cleaned or cleaned.startswith("/") or ".." in cleaned.split("/"):
        raise ProdoxError("INVALID_INPUT", f"invalid lock path {path!r}")
    return cleaned


def _overlap(a: str, b: str) -> bool:
    a, b = a.rstrip("/"), b.rstrip("/")
    return (a == b or fnmatch.fnmatch(a, b) or fnmatch.fnmatch(b, a)
            or a.startswith(b.rstrip("*") + "/") or b.startswith(a.rstrip("*") + "/"))


def _lock_warnings(conn: Conn, task_id: str, paths: list[str], now: float) -> list[dict[str, str]]:
    if not paths:
        return []
    warnings = []
    for r in conn.execute(
        "SELECT id, holder, paths FROM t_tasks WHERE state = 'claimed' AND lease_expires_at >= ? AND id != ?", (now, task_id)
    ):
        for mine in paths:
            for theirs in _loads(r["paths"], []):
                if _overlap(mine, theirs):
                    warnings.append({"task_id": r["id"], "holder": r["holder"], "path": theirs, "overlaps": mine})
    return warnings


def claim(conn: Conn, ctx: Ctx, task_id: str | None = None, paths: list[str] | None = None) -> dict[str, Any]:
    """Atomic claim: pick and update inside one BEGIN IMMEDIATE so two agents can never hold the same task."""
    require(ctx, "claim")
    paths = [_lock_path(p) for p in (paths or [])]
    if task_id:
        get_task(conn, ctx, task_id)
    lease_id = db.new_id("lease_")
    with db.tx(conn):
        now = conn.settings.clock()
        if task_id is None:
            row = db.one(
                conn,
                "SELECT id FROM t_tasks WHERE state = 'open' OR (state = 'claimed' AND lease_expires_at < ?) ORDER BY rid LIMIT 1",
                (now,),
            )
            if row is None:
                raise ProdoxError("NOT_FOUND", "no open tasks")
            task_id = row["id"]
        cur = conn.execute(
            "UPDATE tasks SET state='claimed', holder=?, lease_id=?, lease_expires_at=?, heartbeat_at=?, paths=? "
            "WHERE id=? AND org_id=? AND project_id=? AND (state='open' OR (state='claimed' AND lease_expires_at < ?))",
            (ctx.actor, lease_id, now + conn.settings.lease_seconds, now, json.dumps(paths), task_id,
             ctx.org_id, ctx.project_id, now),
        )
        if cur.rowcount != 1:
            raise ProdoxError("CONFLICT", f"task {task_id} is already claimed")
        warnings = _lock_warnings(conn, task_id, paths, now)
        db.audit(conn, ctx, "claim_task", task_id, {"lease_id": lease_id, "paths": paths})
    return {"task_id": task_id, "lease_id": lease_id, "lease_expires_at": now + conn.settings.lease_seconds,
            "warnings": warnings}


def _live_lease(conn: Conn, task_id: str, lease_id: str) -> dict[str, Any]:
    row = db.one(conn, "SELECT * FROM t_tasks WHERE id = ?", (task_id,))
    if not row:
        raise ProdoxError("NOT_FOUND", f"task {task_id} not found")
    if row["state"] != "claimed" or row["lease_id"] != lease_id or (row["lease_expires_at"] or 0) < conn.settings.clock():
        raise ProdoxError("LEASE_EXPIRED", f"lease {lease_id} is no longer valid for {task_id}")
    return row


def heartbeat(conn: Conn, ctx: Ctx, task_id: str, lease_id: str) -> dict[str, Any]:
    require(ctx, "claim")
    with db.tx(conn):
        _live_lease(conn, task_id, lease_id)
        now = conn.settings.clock()
        expires = now + conn.settings.lease_seconds
        conn.execute("UPDATE tasks SET lease_expires_at=?, heartbeat_at=? WHERE id=? AND lease_id=?", (expires, now, task_id, lease_id))
        db.audit(conn, ctx, "heartbeat_task", task_id)
    return {"task_id": task_id, "lease_id": lease_id, "lease_expires_at": expires}


def release(conn: Conn, ctx: Ctx, task_id: str, lease_id: str, done: bool = False) -> dict[str, Any]:
    require(ctx, "claim")
    with db.tx(conn):
        task = _live_lease(conn, task_id, lease_id)
        conn.execute(
            "UPDATE tasks SET state=?, holder=NULL, lease_id=NULL, lease_expires_at=NULL WHERE id=? AND lease_id=?",
            ("done" if done else "open", task_id, lease_id),
        )
        if done and task["kind"] == "drift" and task["doc_id"]:
            ingest.reset_drift_baseline(conn, ctx, task["doc_id"])
        db.audit(conn, ctx, "release_task", task_id, {"done": done})
    return {"task_id": task_id, "state": "done" if done else "open"}


def write_handoff(
    conn: Conn, ctx: Ctx, task_id: str, summary: str, done: list[str], next_steps: list[str]
) -> dict[str, Any]:
    require(ctx, "handoff")
    get_task(conn, ctx, task_id)
    if not summary.strip():
        raise ProdoxError("INVALID_INPUT", "summary is required")
    cur = conn.execute(
        "INSERT INTO handoffs(org_id, project_id, task_id, summary, done, next_steps, actor, created_at) VALUES (?,?,?,?,?,?,?,?)",
        (ctx.org_id, ctx.project_id, task_id, summary, json.dumps(done), json.dumps(next_steps), ctx.actor,
         conn.settings.now_iso()),
    )
    db.audit(conn, ctx, "write_handoff", task_id)
    return {"id": cur.lastrowid, "task_id": task_id}


def latest_handoff(conn: Conn, task_id: str) -> dict[str, Any] | None:
    row = db.one(conn, "SELECT * FROM t_handoffs WHERE task_id = ? ORDER BY id DESC LIMIT 1", (task_id,))
    if not row:
        return None
    return {"summary": row["summary"], "done": _loads(row["done"], []), "next_steps": _loads(row["next_steps"], []),
            "actor": row["actor"], "created_at": row["created_at"]}


# ---- decisions ---------------------------------------------------------------

def list_decisions(conn: Conn, ctx: Ctx, status: str = "approved", branch: str | None = None) -> list[dict[str, Any]]:
    require(ctx, "read")
    branch = branch or auth.get_project(conn, ctx)["default_branch"]
    sql = "SELECT * FROM t_docs WHERE branch = ? AND type = 'adr' AND tombstoned = 0 AND blocked = 0"
    args: list[Any] = [branch]
    if status != "all":
        sql, args = sql + " AND status = ?", [*args, status]
    out = []
    for r in db.rows(conn, sql + " ORDER BY doc_id", args):
        fm = json.loads(r["fm"])
        out.append({"doc_id": r["doc_id"], "title": r["title"], "status": r["status"], "path": r["path"],
                    "topics": fm.get("topics", []), "decision": fm.get("decision", ""),
                    "supersedes": links_of(fm)["supersedes"]})
    return out


def decision_conflicts(conn: Conn, fm: dict[str, Any], branch: str) -> list[dict[str, str]]:
    """FR-15: an approved ADR conflicts when it shares a topic or is textually close, unless explicitly superseded.

    Textual matches must be close in absolute terms (CONFLICT_COSINE) and in relative terms: ADRs share a lot of
    wording, so only those within CONFLICT_MARGIN of the closest match count. A decision can still conflict with two."""
    superseded = set(links_of(fm)["supersedes"])
    topics = set(fm.get("topics") or [])
    mine = f"{fm.get('title', '')} {fm.get('decision', '')}"
    out = []
    textual: list[tuple[float, dict[str, str]]] = []
    for r in db.rows(conn, "SELECT doc_id, title, fm FROM t_docs WHERE branch = ? AND type = 'adr' AND status = 'approved' "
                           "AND tombstoned = 0", (branch,)):
        if r["doc_id"] == fm.get("id") or r["doc_id"] in superseded:
            continue
        other = json.loads(r["fm"])
        shared = topics & set(other.get("topics") or [])
        if shared:
            out.append({"doc_id": r["doc_id"], "title": r["title"], "reason": f"shares topic {sorted(shared)[0]}"})
            continue
        score = search.hashed_cosine(mine, f"{other.get('title', '')} {other.get('decision', '')}")
        if score >= CONFLICT_COSINE:
            textual.append((score, {"doc_id": r["doc_id"], "title": r["title"], "reason": "decision text is very similar"}))
    if textual:
        cutoff = max(CONFLICT_COSINE, max(score for score, _ in textual) - CONFLICT_MARGIN)
        out.extend(hit for score, hit in textual if score >= cutoff)
    return out


# ---- proposals ---------------------------------------------------------------

def _validated_path(path: str, allow_plain: bool = False) -> str:
    """Docs live under docs/; plain-Markdown projects (doc_scope 'all') allow any .md file."""
    try:
        rel = safe_relpath(path)
    except GitError as exc:
        raise ProdoxError("INVALID_INPUT", str(exc)) from exc
    if not rel.endswith(".md") or not (allow_plain or rel.startswith("docs/")):
        raise ProdoxError("INVALID_INPUT", "path must be a Markdown file" + ("" if allow_plain else " under docs/"))
    return rel


def _duplicates(conn: Conn, branch: str, emb: np.ndarray) -> tuple[str, float] | None:
    best: tuple[str, float] | None = None
    queries = (
        "SELECT doc_id AS id, body_emb FROM t_docs WHERE branch = ? AND tombstoned = 0 AND blocked = 0 AND body_emb IS NOT NULL",
        "SELECT doc_id AS id, body_emb FROM t_proposals WHERE branch = ? AND state = 'pending' AND kind = 'new' AND body_emb IS NOT NULL",
    )
    for sql in queries:
        for r in conn.execute(sql, (branch,)):
            sim = float(emb @ np.frombuffer(r["body_emb"], dtype=np.float32))
            if sim >= DUPLICATE_THRESHOLD and (best is None or sim > best[1]):
                best = (r["id"], sim)
    return best


def propose(
    conn: Conn, ctx: Ctx, *, path: str, content: str, task_id: str | None = None, rationale: str = "",
    model: str | None = None, doc_id: str | None = None, pr: str | None = None, branch: str | None = None,
    hold: bool = False, replaces: str | None = None,
) -> dict[str, Any]:
    """`replaces`: a person changing a doc's format, which changes its id; the old doc at `path` is retired on approval."""
    require(ctx, "propose")
    if replaces and ctx.actor_type != "human":
        raise ProdoxError("FORBIDDEN", "only people change a document's format")
    proj = auth.get_project(conn, ctx)
    branch = ingest.check_branch(branch or proj["default_branch"])
    allow_plain = proj.get("doc_scope") == "all"
    path = _validated_path(path, allow_plain)
    if len(content) > MAX_CONTENT_CHARS:
        raise ProdoxError("INVALID_INPUT", "content is too large")
    try:
        fm, body = parse_doc(content, path, allow_plain)
    except FrontMatterError as exc:
        raise ProdoxError("INVALID_INPUT", str(exc)) from exc
    if not isinstance(fm.get("id"), str):
        raise ProdoxError("INVALID_INPUT", "front matter needs a string id")
    if doc_id and doc_id != fm["id"]:
        raise ProdoxError("INVALID_INPUT", f"doc_id {doc_id} does not match front matter id {fm['id']}")
    if scan_secrets(content):
        raise ProdoxError("INVALID_INPUT", "content contains a secret and was rejected")
    issues = [i for i in lint_doc(fm, body) if i["level"] == "error"]
    if issues:
        raise ProdoxError("INVALID_INPUT", "; ".join(i["message"] for i in issues[:5]))
    if ctx.actor_type == "agent":
        if not task_id:
            raise ProdoxError("INVALID_INPUT", "task_id is required for agent proposals")
        get_task(conn, ctx, task_id)

    existing = db.one(conn, "SELECT * FROM t_docs WHERE branch = ? AND doc_id = ? AND tombstoned = 0", (branch, fm["id"]))
    if existing and existing["path"] != path:
        raise ProdoxError("INVALID_INPUT", f"{fm['id']} lives at {existing['path']}")
    if not existing:
        clash = db.one(conn, "SELECT doc_id FROM t_docs WHERE branch = ? AND path = ? AND tombstoned = 0", (branch, path))
        if clash and clash["doc_id"] != replaces:
            raise ProdoxError("CONFLICT", f"{path} already holds {clash['doc_id']}")
        if not clash:
            replaces = None
    else:
        replaces = None
    kind = "edit" if existing or replaces else "new"
    if fm.get("plain") and existing and existing["body"].endswith("\n") and not content.endswith("\n"):
        content, body = content + "\n", body + "\n"  # editors drop the final newline; keep the file as it was
    warnings: list[str] = []
    emb = search.get_embedder("hash").embed([f"{fm.get('title', '')}\n{body}"])[0]
    if kind == "new":
        dup = _duplicates(conn, branch, emb)
        if dup:
            msg = f"near-duplicate of {dup[0]} (cosine {dup[1]:.2f})"
            if ctx.actor_type == "agent":
                raise ProdoxError("DUPLICATE", msg)
            warnings.append(msg)
        if ctx.actor_type == "agent":
            used = db.one(conn, "SELECT COUNT(*) AS n FROM t_proposals WHERE task_id = ? AND kind = 'new'", (task_id,))["n"]
            if used >= conn.settings.doc_budget:
                raise ProdoxError("BUDGET_EXCEEDED", f"task {task_id} already proposed {used} new docs (budget {conn.settings.doc_budget})")
    if fm.get("type") == "adr":
        conflicts = decision_conflicts(conn, fm, branch)
        if conflicts:
            msg = "conflicts with " + ", ".join(f"{c['doc_id']} ({c['reason']})" for c in conflicts)
            if ctx.actor_type == "agent":
                raise ProdoxError("CONFLICT", msg + "; link `supersedes` to replace a decision")
            warnings.append(msg)

    old_text = doc_text(json.loads(existing["fm"]), existing["body"]) if existing else ""
    diff_hash = hashlib.sha256("".join(difflib.unified_diff(old_text.splitlines(True), content.splitlines(True))).encode()).hexdigest()
    proposal_id = db.new_id("prop_")
    conn.execute(
        "INSERT INTO proposals(id, org_id, project_id, kind, doc_id, path, content, branch, rationale, actor_type, actor, model, "
        "task_id, pr, diff_hash, body_emb, created_at, base_version, base_content, replaces) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (proposal_id, ctx.org_id, ctx.project_id, kind, fm["id"], path, content, branch, rationale, ctx.actor_type,
         ctx.actor, model, task_id, pr, diff_hash, emb.astype(np.float32).tobytes(), conn.settings.now_iso(),
         existing["version"] if existing else None, old_text if existing else None, replaces),
    )
    db.audit(conn, ctx, "propose", proposal_id, {"doc_id": fm["id"], "kind": kind, "model": model, "task_id": task_id})
    pending = {"id": proposal_id, "state": "pending", "doc_id": fm["id"], "kind": kind, "path": path, "warnings": warnings}
    # `hold` keeps a proposal pending regardless of policy (the demo seeds one change for people to try approving).
    if proj["require_human_approval"] or hold:
        return pending
    row = db.one(conn, "SELECT * FROM t_proposals WHERE id = ?", (proposal_id,))
    assert row is not None
    try:
        res = _commit_proposal(conn, ctx, row, "approved", auto=True)
    except ProdoxError as exc:
        # The proposal stays pending so a human can still take it; the agent learns why.
        return {**pending, "warnings": [*warnings, f"auto-approve failed, waiting for a human reviewer: {exc.message}"]}
    return {"id": proposal_id, "state": "approved", "auto_approved": True, "doc_id": fm["id"], "kind": kind, "path": path,
            "branch": res["branch"], "commit": res["commit"], "warnings": warnings}


def _proposal_dict(row: dict[str, Any], with_content: bool = True) -> dict[str, Any]:
    keys = ["id", "kind", "doc_id", "path", "branch", "rationale", "state", "actor_type", "actor", "model", "task_id", "pr",
            "diff_hash", "created_at", "decided_by", "decided_at", "decision_note", "pr_ref"]
    out = {k: row[k] for k in keys}
    if with_content:
        out["content"] = row["content"]
    return out


def get_proposal(conn: Conn, ctx: Ctx, proposal_id: str) -> dict[str, Any]:
    require(ctx, "read")
    row = db.one(conn, "SELECT * FROM t_proposals WHERE id = ?", (proposal_id,))
    if not row:
        raise ProdoxError("NOT_FOUND", f"proposal {proposal_id} not found")
    return _proposal_dict(row)


def list_proposals(conn: Conn, ctx: Ctx, state: str | None = "pending") -> list[dict[str, Any]]:
    require(ctx, "read")
    sql, args = "SELECT * FROM t_proposals", []
    if state:
        sql, args = sql + " WHERE state = ?", [state]
    return [_proposal_dict(r, with_content=False) for r in db.rows(conn, sql + " ORDER BY rid", args)]


def _author(conn: Conn, ctx: Ctx) -> tuple[str, str]:
    user = db.one(conn, "SELECT name, email FROM users WHERE id = ?", (ctx.user_id,)) if ctx.user_id else None
    return (user["name"], user["email"]) if user else (ctx.actor or "prodox", "prodox@localhost")


def _rebased_content(proj: dict[str, Any], p: dict[str, Any], existing: dict[str, Any] | None) -> str:
    """Proposal text replayed onto the current doc when it changed after the proposal was made (3-way merge)."""
    if p["kind"] != "edit" or p["base_content"] is None or not existing:
        return p["content"]
    # Compare text, not version: a Git edit synced without a version bump is still a newer document.
    current = doc_text(json.loads(existing["fm"]), existing["body"])
    if current == p["base_content"]:
        return p["content"]
    stale = ProdoxError("CONFLICT", "document changed since this proposal; re-read and propose again")
    if not proj["repo_path"]:
        raise stale
    try:
        merged, conflicts = LocalGit(proj["repo_path"]).merge_text(p["base_content"], current, p["content"])
    except GitError as exc:
        raise ProdoxError("CONFLICT", f"could not merge with the current document: {exc}") from exc
    if conflicts:
        raise stale
    return merged


def _commit_proposal(
    conn: Conn, ctx: Ctx, p: dict[str, Any], status: str, note: str | None = None, *, auto: bool = False,
) -> dict[str, Any]:
    """Shared approve/transition path: commit on `prodox/<id>`, then record the doc as approved DB-only until merged.

    `auto` marks a policy approval (project does not require human approval), not a person's decision.
    """
    proj = auth.get_project(conn, ctx)
    existing = db.one(conn, "SELECT * FROM t_docs WHERE branch = ? AND doc_id = ? AND tombstoned = 0", (p["branch"], p["doc_id"]))
    try:
        fm, body = parse_doc(_rebased_content(proj, p, existing), p["path"], proj.get("doc_scope") == "all")
    except FrontMatterError as exc:
        raise ProdoxError("CONFLICT", f"merged document is invalid: {exc}") from exc
    fm["status"] = status
    fm["version"] = existing["version"] + 1 if existing else int(fm.get("version") or 1)
    fm = canonicalize(fm)
    issues = [i for i in lint_doc(fm, body) if i["level"] == "error"]
    if issues:
        raise ProdoxError("INVALID_INPUT", "; ".join(i["message"] for i in issues[:5]))
    final_text = doc_text(fm, body)
    branch_name = f"prodox/{p['id']}"
    commit, reader = None, None
    if proj["repo_path"]:
        git = LocalGit(proj["repo_path"])
        base = p["branch"] if git.rev_parse(p["branch"]) else proj["default_branch"]
        name, email = _author(conn, ctx)
        try:
            commit = git.commit_files(
                base, branch_name, {p["path"]: final_text}, name, email,
                f"docs: {p['doc_id']} {status} via Pro-Dox",
                {"Prodox-Actor": f"{p['actor_type']}:{p['actor']}", "Prodox-Model": p["model"] or "",
                 "Prodox-Task": p["task_id"] or "", "Prodox-PR": p["pr"] or ""},
            )
        except GitError as exc:
            raise ProdoxError("CONFLICT", f"could not write the Git branch: {exc}") from exc
        reader = ingest.GitSource(git, base)
    provenance = {"actor_type": p["actor_type"], "actor": p["actor"], "model": p["model"], "task_id": p["task_id"],
                  "pr": p["pr"], "diff_hash": p["diff_hash"], "note": f"approved by {ctx.actor}"}
    if auto:
        provenance["note"] = "auto-approved: project does not require human approval"
        provenance["auto_approved"] = True
    with db.tx(conn):
        res = ingest.store_doc(
            conn, ctx, p["branch"], path=p["path"], fm=fm, body=body, source="proposal", commit=commit, reader=reader,
            provenance=provenance, pr_ref=branch_name if commit else None,
        )
        if p["replaces"] and p["replaces"] != p["doc_id"]:
            conn.execute("UPDATE docs SET tombstoned = 1, updated_at = ? WHERE org_id=? AND project_id=? AND branch=? AND doc_id=?",
                         (conn.settings.now_iso(), ctx.org_id, ctx.project_id, p["branch"], p["replaces"]))
            search.delete_chunks(conn, ctx.org_id, ctx.project_id, p["branch"], p["replaces"])
        conn.execute(
            "UPDATE proposals SET state='approved', decided_by=?, decided_at=?, decision_note=?, pr_ref=? WHERE id=?",
            ("policy:auto" if auto else ctx.actor, conn.settings.now_iso(), note, branch_name if commit else None, p["id"]),
        )
        db.audit(conn, ctx, "auto_approve" if auto else "approve", p["id"],
                 {"doc_id": p["doc_id"], "status": status, "branch": branch_name if commit else None})
    return {"id": p["id"], "state": "approved", "doc_id": p["doc_id"], "status": status,
            "branch": branch_name if commit else None, "commit": commit, "issues": res["issues"]}


def approve(conn: Conn, ctx: Ctx, proposal_id: str, note: str | None = None) -> dict[str, Any]:
    require(ctx, "approve")
    row = db.one(conn, "SELECT * FROM t_proposals WHERE id = ?", (proposal_id,))
    if not row:
        raise ProdoxError("NOT_FOUND", f"proposal {proposal_id} not found")
    if row["state"] != "pending":
        raise ProdoxError("CONFLICT", f"proposal is already {row['state']}")
    return _commit_proposal(conn, ctx, row, "approved", note)


def reject(conn: Conn, ctx: Ctx, proposal_id: str, reason: str | None = None) -> dict[str, Any]:
    require(ctx, "reject")
    with db.tx(conn):
        row = db.one(conn, "SELECT state FROM t_proposals WHERE id = ?", (proposal_id,))
        if not row:
            raise ProdoxError("NOT_FOUND", f"proposal {proposal_id} not found")
        if row["state"] != "pending":
            raise ProdoxError("CONFLICT", f"proposal is already {row['state']}")
        conn.execute(
            "UPDATE proposals SET state='rejected', decided_by=?, decided_at=?, decision_note=? WHERE id=? AND org_id=? AND project_id=?",
            (ctx.actor, conn.settings.now_iso(), reason, proposal_id, ctx.org_id, ctx.project_id),
        )
        db.audit(conn, ctx, "reject", proposal_id, {"reason": reason})
    return {"id": proposal_id, "state": "rejected"}


def transition(conn: Conn, ctx: Ctx, doc_id: str, to: str, branch: str | None = None) -> dict[str, Any]:
    """Lifecycle change, recorded as a proposal auto-approved by the acting human (same commit path)."""
    require(ctx, "transition")
    branch = ingest.check_branch(branch or auth.get_project(conn, ctx)["default_branch"])
    doc = db.one(conn, "SELECT * FROM t_docs WHERE branch = ? AND doc_id = ? AND tombstoned = 0", (branch, doc_id))
    if not doc:
        raise ProdoxError("NOT_FOUND", f"doc {doc_id} not found")
    if doc["blocked"]:
        raise ProdoxError("INVALID_INPUT", "blocked documents cannot change state")
    if to == "rejected" and doc["status"] in TRUST_STATUSES:
        with db.tx(conn):
            conn.execute(
                "UPDATE docs SET tombstoned=1, updated_at=? WHERE org_id=? AND project_id=? AND branch=? AND doc_id=?",
                (conn.settings.now_iso(), ctx.org_id, ctx.project_id, branch, doc_id),
            )
            search.delete_chunks(conn, ctx.org_id, ctx.project_id, branch, doc_id)
            db.bump_index(conn, ctx.org_id, ctx.project_id, branch)
            db.audit(conn, ctx, "transition", doc_id, {"from": doc["status"], "to": "rejected"})
        return {"doc_id": doc_id, "status": "rejected"}
    if not can_transition(doc["status"], to) or to == "rejected":
        raise ProdoxError("CONFLICT", f"cannot move {doc_id} from {doc['status']} to {to}")
    proposal_id = db.new_id("prop_")
    content = doc_text(json.loads(doc["fm"]), doc["body"])
    conn.execute(
        "INSERT INTO proposals(id, org_id, project_id, kind, doc_id, path, content, branch, rationale, actor_type, actor, "
        "created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
        (proposal_id, ctx.org_id, ctx.project_id, "transition", doc_id, doc["path"], content, branch,
         f"{doc['status']} -> {to}", ctx.actor_type, ctx.actor, conn.settings.now_iso()),
    )
    row = db.one(conn, "SELECT * FROM t_proposals WHERE id = ?", (proposal_id,))
    assert row is not None
    result = _commit_proposal(conn, ctx, row, to)
    db.audit(conn, ctx, "transition", doc_id, {"from": doc["status"], "to": to})
    return {**result, "doc_id": doc_id, "status": to}
