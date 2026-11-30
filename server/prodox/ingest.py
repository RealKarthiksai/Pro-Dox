"""Git -> index: sync docs, lint, scan, chunk, link, tombstone and detect drift."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any, Protocol

from . import auth, db, search
from .auth import Ctx
from .db import Conn
from .errors import ProdoxError
from .gitio import SKIP_DIRS, GitError, LocalGit, safe_ref
from .schema import FrontMatterError, lint_doc, links_of, parse, parse_code_link, scan_secrets, doc_text, parse_doc
from .symbols import find_symbol


class Source(Protocol):
    def list_docs(self, scope: str = "docs") -> list[str]: ...
    def read(self, path: str) -> str | None: ...


def _is_doc_path(path: str) -> bool:
    return path.lower().endswith(".md") and not any(part in SKIP_DIRS for part in path.split("/")[:-1])


class GitSource:
    """Reads committed content only; the working tree is never consulted."""

    def __init__(self, git: LocalGit, ref: str):
        self.git, self.ref = git, ref
        self._cache: dict[str, str] = {}

    def list_docs(self, scope: str = "docs") -> list[str]:
        listed = self.git.ls_tree(self.ref) if scope == "all" else self.git.ls_tree(self.ref, "docs")
        paths = [p for p in listed if _is_doc_path(p)]
        self._cache.update(self.git.read_files(self.ref, paths))  # one git process for all docs
        return paths

    def read(self, path: str) -> str | None:
        cached = self._cache.get(path)
        return cached if cached is not None else self.git.show(self.ref, path)


class FsSource:
    """`sync --worktree`: reads the filesystem, including uncommitted edits."""

    def __init__(self, root: Path):
        self.root = root.resolve()

    def list_docs(self, scope: str = "docs") -> list[str]:
        top = self.root if scope == "all" else self.root / "docs"
        if not top.is_dir():
            return []
        return sorted(rel for p in top.rglob("*.md") if _is_doc_path(rel := p.relative_to(self.root).as_posix()))

    def read(self, path: str) -> str | None:
        target = (self.root / path).resolve()
        if not target.is_relative_to(self.root) or not target.is_file():
            return None
        return target.read_text(encoding="utf-8")


def sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def code_hash(reader: Source, link: str) -> str:
    """Hash of the linked code: the symbol's source, a line range, or the whole file."""
    path, symbol, rng = parse_code_link(link)
    try:
        text = reader.read(path)
    except GitError:  # a link like ../../x is unusable, not fatal
        return "missing"
    if text is None:
        return "missing"
    if rng:
        return sha("\n".join(text.splitlines()[rng[0] - 1:rng[1]]))
    if symbol:
        sym = find_symbol(path, text, symbol)
        if sym:
            return sha("\n".join(text.splitlines()[sym.start - 1:sym.end]))
    return sha(text)


def check_branch(branch: str) -> str:
    try:
        return safe_ref(branch)
    except GitError as exc:
        raise ProdoxError("INVALID_INPUT", str(exc)) from exc


def _open_drift_task(conn: Conn, ctx: Ctx, doc_id: str, doc_type: str, path: str) -> None:
    title = f"Update {doc_id} for change in {path}"
    if db.one(conn, "SELECT 1 AS x FROM t_tasks WHERE title = ? AND state != 'done'", (title,)):
        return
    reqs = [doc_id] if doc_type == "requirement" else []
    conn.execute(
        "INSERT INTO tasks(id, org_id, project_id, title, kind, state, requirement_ids, doc_id, created_at) "
        "VALUES (?,?,?,?,?,?,?,?,?)",
        (db.new_id("TASK-"), ctx.org_id, ctx.project_id, title, "drift", "open", json.dumps(reqs), doc_id,
         conn.settings.now_iso()),
    )


def reset_drift_baseline(conn: Conn, ctx: Ctx, doc_id: str) -> None:
    """Closing a drift task acknowledges the code change: re-baseline the doc's code links so the next sync is quiet."""
    proj = auth.get_project(conn, ctx)
    if not proj["repo_path"]:
        return
    git = LocalGit(proj["repo_path"])
    if not git.exists():
        return
    scope = (ctx.org_id, ctx.project_id, doc_id)
    for branch in [r["branch"] for r in db.rows(conn, "SELECT DISTINCT branch FROM t_links WHERE doc_id = ?", (doc_id,))]:
        if git.rev_parse(branch) is None:
            continue
        reader = GitSource(git, branch)
        for r in db.rows(conn, "SELECT target FROM t_links WHERE branch = ? AND doc_id = ? AND kind = 'code'", (branch, doc_id)):
            conn.execute("UPDATE links SET code_hash = ? WHERE org_id=? AND project_id=? AND doc_id=? AND branch=? AND kind='code' AND target=?",
                         (code_hash(reader, r["target"]), *scope, branch, r["target"]))
        conn.execute("UPDATE docs SET stale = 0 WHERE org_id=? AND project_id=? AND doc_id=? AND branch=?", (*scope, branch))


def store_doc(
    conn: Conn, ctx: Ctx, branch: str, *, path: str, fm: dict[str, Any], body: str, source: str,
    commit: str | None, reader: Source | None = None, provenance: dict[str, Any] | None = None,
    confidence: float | None = None, meta: dict[str, Any] | None = None, pr_ref: str | None = None,
) -> dict[str, Any]:
    """Upsert one doc (key org, project, branch, doc_id) with its chunks, links and version row."""
    org, project, doc_id = ctx.org_id, ctx.project_id, str(fm["id"])
    text = doc_text(fm, body)
    issues = lint_doc(fm, body)
    secrets = scan_secrets(text)
    blocked = bool(secrets)
    if blocked:
        issues = [{"level": "error", "code": "secret",
                   "message": f"{s['pattern']} at line {s['line']}: document blocked, not indexed"} for s in secrets] + issues
    status = str(fm.get("status", "draft"))
    prov = provenance or {}
    if status in ("agent_proposed", "unverified"):
        trust = status
    elif prov.get("auto_approved") and prov.get("actor_type") == "agent":
        trust = "agent"
    elif source == "generated":
        trust = "generated"
    else:
        trust = "human"
    body_hash = sha(body)
    version = int(fm["version"]) if isinstance(fm.get("version"), int) else 1
    existing = db.one(
        conn, "SELECT body_hash, version, tombstoned FROM t_docs WHERE branch = ? AND doc_id = ?", (branch, doc_id)
    )
    unchanged = bool(existing and existing["body_hash"] == body_hash and existing["version"] == version
                     and not existing["tombstoned"])
    old_hashes = {
        (r["kind"], r["target"]): r["code_hash"]
        for r in conn.execute("SELECT kind, target, code_hash FROM t_links WHERE branch = ? AND doc_id = ?", (branch, doc_id))
    }
    link_rows, drifted = [], []
    for kind, targets in links_of(fm).items():
        for target in targets:
            current = code_hash(reader, target) if kind == "code" and reader else None
            baseline = current
            if unchanged and current is not None and old_hashes.get((kind, target)) is not None:
                baseline = old_hashes[(kind, target)]
                if current != baseline:
                    drifted.append(parse_code_link(target)[0])
            link_rows.append((org, project, branch, doc_id, kind, target, baseline))

    now = conn.settings.now_iso()
    emb = None if blocked else search.get_embedder("hash").embed([f"{fm.get('title', '')}\n{body}"])[0].tobytes()
    conn.execute(
        "INSERT OR REPLACE INTO docs(org_id, project_id, branch, doc_id, type, title, status, trust, owner, version, path, "
        "source, commit_sha, stale, tombstoned, blocked, fm, body, body_hash, body_emb, confidence, meta, pr_ref, lint, updated_at) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?,?,?,?,?,?,?)",
        (org, project, branch, doc_id, str(fm.get("type", "")), str(fm.get("title") or doc_id), status, trust,
         str(fm.get("owner") or ""), version, path, source, commit, 1 if drifted else 0, 1 if blocked else 0,
         json.dumps(fm, default=str), "" if blocked else body, body_hash, emb, confidence, json.dumps(meta or {}),
         pr_ref, json.dumps(issues), now),
    )
    conn.execute("DELETE FROM links WHERE org_id=? AND project_id=? AND branch=? AND doc_id=?", (org, project, branch, doc_id))
    conn.executemany(
        "INSERT INTO links(org_id, project_id, branch, doc_id, kind, target, code_hash) VALUES (?,?,?,?,?,?,?)", link_rows
    )
    if blocked:
        search.delete_chunks(conn, org, project, branch, doc_id)
    else:
        search.write_chunks(conn, org, project, branch, doc_id, str(fm.get("title") or doc_id), body)
    if not unchanged:
        p = provenance or {"actor_type": "git", "actor": "git"}
        conn.execute(
            "INSERT INTO doc_versions(org_id, project_id, branch, doc_id, version, body_hash, actor_type, actor, model, task_id, "
            "pr, diff_hash, commit_sha, note, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (org, project, branch, doc_id, version, body_hash, p.get("actor_type", "git"), p.get("actor"), p.get("model"),
             p.get("task_id"), p.get("pr"), p.get("diff_hash"), commit, p.get("note"), now),
        )
    for code_path in dict.fromkeys(drifted):
        _open_drift_task(conn, ctx, doc_id, str(fm.get("type", "")), code_path)
    db.bump_index(conn, org, project, branch)
    return {"doc_id": doc_id, "blocked": blocked, "changed": not unchanged, "stale": bool(drifted),
            "drifted": drifted, "issues": issues}


def project_git(conn: Conn, ctx: Ctx) -> tuple[dict[str, Any], LocalGit]:
    proj = auth.get_project(conn, ctx)
    if not proj["repo_path"]:
        raise ProdoxError("INVALID_INPUT", "project has no repository")
    git = LocalGit(proj["repo_path"])
    if not git.exists():
        raise ProdoxError("NOT_FOUND", "repository path is not a git repository")
    return proj, git


def sync_project(conn: Conn, ctx: Ctx, branch: str | None = None, worktree: bool = False) -> dict[str, Any]:
    proj, git = project_git(conn, ctx)
    branch = check_branch(branch or proj["default_branch"])
    commit = git.rev_parse(branch)
    if commit is None:
        raise ProdoxError("NOT_FOUND", f"branch {branch} not found")
    reader: Source = FsSource(Path(proj["repo_path"])) if worktree else GitSource(git, branch)
    report: dict[str, Any] = {"branch": branch, "commit": commit, "added": 0, "updated": 0, "unchanged": 0,
                              "tombstoned": 0, "blocked": [], "errors": [], "stale": [], "pending_merge": []}
    known = {r["doc_id"]: r for r in db.rows(
        conn, "SELECT doc_id, source, tombstoned, body_hash, fm, pr_ref FROM t_docs WHERE branch = ?", (branch,))}
    seen: set[str] = set()
    allow_plain = proj.get("doc_scope") == "all"
    with db.tx(conn):
        for path in sorted(reader.list_docs("all" if allow_plain else "docs")):
            text = reader.read(path)
            try:
                if text is None:
                    raise FrontMatterError("unreadable file")
                fm, body = parse_doc(text, path, allow_plain)
                if not isinstance(fm.get("id"), str) or not fm["id"]:
                    raise FrontMatterError("front matter has no string `id`")
            except FrontMatterError as exc:
                report["errors"].append({"path": path, "error": str(exc)})
                continue
            if fm["id"] in seen:
                report["errors"].append({"path": path, "error": f"duplicate id {fm['id']}"})
                continue
            seen.add(fm["id"])
            row = known.get(fm["id"])
            if row and row["source"] == "proposal" and row["pr_ref"] and (
                row["body_hash"] != sha(body) or json.loads(row["fm"]) != json.loads(json.dumps(fm, default=str))
            ):
                report["pending_merge"].append(fm["id"])  # approved in Pro-Dox, branch not merged yet: keep it
                continue
            conn.execute("SAVEPOINT doc")
            try:
                res = store_doc(conn, ctx, branch, path=path, fm=fm, body=body, source="git", commit=commit, reader=reader)
            except (GitError, ValueError, TypeError, KeyError, AttributeError) as exc:
                conn.execute("ROLLBACK TO doc")
                conn.execute("RELEASE doc")
                seen.discard(fm["id"])
                report["errors"].append({"path": path, "error": f"{type(exc).__name__}: {exc}"})
                continue
            conn.execute("RELEASE doc")
            if res["blocked"]:
                report["blocked"].append(res["doc_id"])
            if res["stale"]:
                report["stale"].append(res["doc_id"])
            if fm["id"] not in known or known[fm["id"]]["tombstoned"]:
                report["added"] += 1
            elif res["changed"]:
                report["updated"] += 1
            else:
                report["unchanged"] += 1
        for doc_id, row in known.items():
            if row["source"] == "git" and doc_id not in seen and not row["tombstoned"]:
                conn.execute(
                    "UPDATE docs SET tombstoned = 1, updated_at = ? WHERE org_id=? AND project_id=? AND branch=? AND doc_id=?",
                    (conn.settings.now_iso(), ctx.org_id, ctx.project_id, branch, doc_id),
                )
                search.delete_chunks(conn, ctx.org_id, ctx.project_id, branch, doc_id)
                report["tombstoned"] += 1
        conn.execute(
            "INSERT INTO branches(org_id, project_id, branch, head_commit, synced_at) VALUES (?,?,?,?,?) "
            "ON CONFLICT(org_id, project_id, branch) DO UPDATE SET head_commit = excluded.head_commit, synced_at = excluded.synced_at",
            (ctx.org_id, ctx.project_id, branch, commit, conn.settings.now_iso()),
        )
        db.bump_index(conn, ctx.org_id, ctx.project_id, branch)
        db.audit(conn, ctx, "sync", branch, {k: report[k] for k in ("commit", "added", "updated", "tombstoned")})
    return report


def drift_check(repo: str | Path, base: str, head: str) -> list[dict[str, str]]:
    """CI check: docs whose linked code changed between base and head while the doc did not."""
    git = LocalGit(repo)
    try:
        changed = set(git.diff_names(base, head))
    except GitError as exc:
        raise ProdoxError("INVALID_INPUT", str(exc)) from exc
    old, new = GitSource(git, base), GitSource(git, head)
    out = []
    for path in new.list_docs():
        text = new.read(path)
        if text is None or path in changed:
            continue
        try:
            fm, _ = parse(text)
        except FrontMatterError:
            continue
        for link in links_of(fm)["code"]:
            if code_hash(old, link) != code_hash(new, link):
                out.append({"doc_id": str(fm.get("id")), "doc_path": path, "code_link": link})
    return out


def lint_tree(root: Path) -> dict[str, list[dict[str, str]]]:
    """`prodox lint <path>`: lint every Markdown doc under a directory (or one file)."""
    files = [root] if root.is_file() else sorted(root.rglob("*.md"))
    report: dict[str, list[dict[str, str]]] = {}
    for f in files:
        try:
            fm, body = parse(f.read_text(encoding="utf-8"))
        except FrontMatterError as exc:
            report[str(f)] = [{"level": "error", "code": "front_matter", "message": str(exc)}]
            continue
        issues = lint_doc(fm, body) + [
            {"level": "error", "code": "secret", "message": f"{s['pattern']} at line {s['line']}"}
            for s in scan_secrets(f.read_text(encoding="utf-8"))
        ]
        report[str(f)] = issues
    return report

