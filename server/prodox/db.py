"""SQLite stand-in for Postgres + RLS.

Tenant isolation: reads go through `t_<table>` views that filter on
`current_org()` / `current_project()`; with no tenant set both are NULL, so
the views return zero rows. Writes go to base tables with explicit ids.
"""
from __future__ import annotations

import json
import secrets
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from .config import Settings

TENANT_TABLES = (
    "docs", "doc_versions", "chunks", "links", "tasks", "handoffs", "proposals",
    "jobs", "audit", "test_results", "branches", "index_versions",
)

DDL = """
CREATE TABLE IF NOT EXISTS orgs(id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS org_members(org_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('owner','admin','member')), PRIMARY KEY(org_id, user_id));
CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, org_id TEXT NOT NULL, name TEXT NOT NULL, profile TEXT NOT NULL DEFAULT 'standard', default_branch TEXT NOT NULL DEFAULT 'main', repo_path TEXT, require_human_approval INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, UNIQUE(org_id, name));
CREATE TABLE IF NOT EXISTS project_members(org_id TEXT NOT NULL, project_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('viewer','developer','reviewer')), PRIMARY KEY(project_id, user_id));
CREATE TABLE IF NOT EXISTS tokens(id TEXT PRIMARY KEY, org_id TEXT NOT NULL, project_id TEXT, user_id TEXT, actor_type TEXT NOT NULL CHECK(actor_type IN ('human','agent')), label TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL, scopes TEXT NOT NULL DEFAULT '[]', expires_at REAL, revoked INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS docs(
  org_id TEXT NOT NULL, project_id TEXT NOT NULL, branch TEXT NOT NULL, doc_id TEXT NOT NULL,
  type TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL, trust TEXT NOT NULL, owner TEXT,
  version INTEGER NOT NULL DEFAULT 1, path TEXT NOT NULL, source TEXT NOT NULL, commit_sha TEXT,
  stale INTEGER NOT NULL DEFAULT 0, tombstoned INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0,
  fm TEXT NOT NULL, body TEXT NOT NULL, body_hash TEXT NOT NULL, body_emb BLOB, confidence REAL,
  meta TEXT NOT NULL DEFAULT '{}', pr_ref TEXT, lint TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL,
  PRIMARY KEY(org_id, project_id, branch, doc_id));
CREATE TABLE IF NOT EXISTS doc_versions(
  id INTEGER PRIMARY KEY AUTOINCREMENT, org_id TEXT NOT NULL, project_id TEXT NOT NULL, branch TEXT NOT NULL,
  doc_id TEXT NOT NULL, version INTEGER NOT NULL, body_hash TEXT NOT NULL, actor_type TEXT NOT NULL, actor TEXT,
  model TEXT, task_id TEXT, pr TEXT, diff_hash TEXT, commit_sha TEXT, note TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chunks(
  id INTEGER PRIMARY KEY AUTOINCREMENT, org_id TEXT NOT NULL, project_id TEXT NOT NULL, branch TEXT NOT NULL,
  doc_id TEXT NOT NULL, ord INTEGER NOT NULL, heading TEXT NOT NULL, text TEXT NOT NULL, sha TEXT NOT NULL,
  embedding BLOB NOT NULL, emb_model TEXT NOT NULL, suspicious INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS chunks_doc ON chunks(org_id, project_id, branch, doc_id);
CREATE TABLE IF NOT EXISTS links(
  id INTEGER PRIMARY KEY AUTOINCREMENT, org_id TEXT NOT NULL, project_id TEXT NOT NULL, branch TEXT NOT NULL,
  doc_id TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL, code_hash TEXT);
CREATE INDEX IF NOT EXISTS links_doc ON links(org_id, project_id, branch, doc_id);
CREATE TABLE IF NOT EXISTS tasks(
  id TEXT PRIMARY KEY, org_id TEXT NOT NULL, project_id TEXT NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'manual',
  state TEXT NOT NULL DEFAULT 'open', requirement_ids TEXT NOT NULL DEFAULT '[]', doc_id TEXT, paths TEXT NOT NULL DEFAULT '[]',
  holder TEXT, lease_id TEXT, lease_expires_at REAL, heartbeat_at REAL, pr TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS handoffs(
  id INTEGER PRIMARY KEY AUTOINCREMENT, org_id TEXT NOT NULL, project_id TEXT NOT NULL, task_id TEXT NOT NULL,
  summary TEXT NOT NULL, done TEXT NOT NULL, next_steps TEXT NOT NULL, actor TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS proposals(
  id TEXT PRIMARY KEY, org_id TEXT NOT NULL, project_id TEXT NOT NULL, kind TEXT NOT NULL, doc_id TEXT NOT NULL,
  path TEXT NOT NULL, content TEXT NOT NULL, branch TEXT NOT NULL, rationale TEXT, state TEXT NOT NULL DEFAULT 'pending',
  actor_type TEXT NOT NULL, actor TEXT, model TEXT, task_id TEXT, pr TEXT, diff_hash TEXT, body_emb BLOB,
  created_at TEXT NOT NULL, decided_by TEXT, decided_at TEXT, decision_note TEXT, pr_ref TEXT,
  base_version INTEGER, base_content TEXT);
CREATE TABLE IF NOT EXISTS jobs(
  id TEXT PRIMARY KEY, org_id TEXT NOT NULL, project_id TEXT NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL,
  result TEXT, error TEXT, created_at TEXT NOT NULL, finished_at TEXT);
CREATE TABLE IF NOT EXISTS audit(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, org_id TEXT, project_id TEXT, actor_type TEXT, actor TEXT,
  action TEXT NOT NULL, target TEXT, detail TEXT);
CREATE TABLE IF NOT EXISTS test_results(
  id INTEGER PRIMARY KEY AUTOINCREMENT, org_id TEXT NOT NULL, project_id TEXT NOT NULL, run_id TEXT NOT NULL,
  name TEXT NOT NULL, classname TEXT, passed INTEGER NOT NULL, ts TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS branches(
  org_id TEXT NOT NULL, project_id TEXT NOT NULL, branch TEXT NOT NULL, head_commit TEXT, synced_at TEXT,
  PRIMARY KEY(org_id, project_id, branch));
CREATE TABLE IF NOT EXISTS index_versions(
  org_id TEXT NOT NULL, project_id TEXT NOT NULL, branch TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(org_id, project_id, branch));

CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
"""

_initialised: set[str] = set()
_init_lock = threading.Lock()


class Conn(sqlite3.Connection):
    """Connection that carries its tenant and settings (one per request/thread)."""

    org: str | None = None
    project: str | None = None
    settings: Settings
    _tx_depth: int = 0


def _view_ddl() -> str:
    return "\n".join(
        f"CREATE VIEW IF NOT EXISTS t_{t} AS SELECT rowid AS rid, * FROM {t} "
        "WHERE org_id = current_org() AND project_id = current_project();"
        for t in TENANT_TABLES
    )


# Columns added after the first release; CREATE TABLE IF NOT EXISTS skips them on old files.
_ADDED_COLUMNS = (
    ("projects", "require_human_approval", "INTEGER NOT NULL DEFAULT 0"),
    ("proposals", "base_version", "INTEGER"),
    ("proposals", "base_content", "TEXT"),
    ("users", "password_hash", "TEXT"),
    ("projects", "github_repo", "TEXT"),
    ("projects", "doc_scope", "TEXT NOT NULL DEFAULT 'docs'"),
    ("proposals", "published_url", "TEXT"),
    ("proposals", "replaces", "TEXT"),
    ("projects", "default_format", "TEXT"),
    ("tokens", "last_used_at", "TEXT"),
    ("tokens", "last_tool", "TEXT"),
)


def _migrate(conn: Conn) -> None:
    """Add missing columns to an existing DB, then rebuild views so `*` sees them."""
    changed: set[str] = set()
    for table, column, decl in _ADDED_COLUMNS:
        have = {r["name"] for r in conn.execute(f"PRAGMA table_info({table})")}
        if column not in have:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {decl}")
            changed.add(table)
    stale = [t for t in TENANT_TABLES if t in changed]
    if stale:
        conn.executescript("".join(f"DROP VIEW IF EXISTS t_{t};" for t in stale) + _view_ddl())


def connect(settings: Settings) -> Conn:
    path = settings.db_path
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(
        path, timeout=30, isolation_level=None, check_same_thread=False, factory=Conn
    )
    conn.settings = settings
    conn.row_factory = sqlite3.Row
    conn.create_function("current_org", 0, lambda: conn.org)
    conn.create_function("current_project", 0, lambda: conn.project)
    conn.execute("PRAGMA journal_mode=WAL")
    key = str(path.resolve())
    if key not in _initialised:
        with _init_lock:
            if key not in _initialised:
                conn.executescript(DDL + _view_ddl())
                _migrate(conn)
                _initialised.add(key)
    return conn


def forget_initialised(path: Path) -> None:
    """Used by restore: the schema must be re-checked after a file swap."""
    _initialised.discard(str(path.resolve()))


def set_tenant(conn: Conn, org: str | None, project: str | None) -> None:
    conn.org, conn.project = org, project


@contextmanager
def tx(conn: Conn) -> Iterator[None]:
    """BEGIN IMMEDIATE transaction; joins an enclosing one instead of nesting."""
    if conn._tx_depth:
        yield
        return
    conn.execute("BEGIN IMMEDIATE")
    conn._tx_depth = 1
    try:
        yield
    except BaseException:
        conn.execute("ROLLBACK")
        raise
    else:
        conn.execute("COMMIT")
    finally:
        conn._tx_depth = 0


def new_id(prefix: str, nbytes: int = 4) -> str:
    return f"{prefix}{secrets.token_hex(nbytes)}"


def rows(conn: Conn, sql: str, args: tuple | list = ()) -> list[dict[str, Any]]:
    return [dict(r) for r in conn.execute(sql, args).fetchall()]


def one(conn: Conn, sql: str, args: tuple | list = ()) -> dict[str, Any] | None:
    r = conn.execute(sql, args).fetchone()
    return dict(r) if r else None


def audit(conn: Conn, ctx: Any, action: str, target: str = "", detail: Any = None) -> None:
    conn.execute(
        "INSERT INTO audit(ts, org_id, project_id, actor_type, actor, action, target, detail) VALUES (?,?,?,?,?,?,?,?)",
        (
            conn.settings.now_iso(),
            getattr(ctx, "org_id", None),
            getattr(ctx, "project_id", None),
            getattr(ctx, "actor_type", None),
            getattr(ctx, "actor", None),
            action,
            target,
            json.dumps(detail, default=str) if detail is not None else None,
        ),
    )


def bump_index(conn: Conn, org: str, project: str, branch: str) -> None:
    conn.execute(
        "INSERT INTO index_versions(org_id, project_id, branch, version) VALUES (?,?,?,1) "
        "ON CONFLICT(org_id, project_id, branch) DO UPDATE SET version = version + 1",
        (org, project, branch),
    )


def backup(settings: Settings, out: Path) -> None:
    src = connect(settings)
    try:
        out.parent.mkdir(parents=True, exist_ok=True)
        dst = sqlite3.connect(out)
        try:
            src.backup(dst)
        finally:
            dst.close()
    finally:
        src.close()


def restore(settings: Settings, backup_file: Path) -> None:
    if not backup_file.is_file():
        raise FileNotFoundError(backup_file)
    settings.db_path.parent.mkdir(parents=True, exist_ok=True)
    src = sqlite3.connect(backup_file)
    try:
        dst = sqlite3.connect(settings.db_path)
        try:
            src.backup(dst)
        finally:
            dst.close()
    finally:
        src.close()
    forget_initialised(settings.db_path)
