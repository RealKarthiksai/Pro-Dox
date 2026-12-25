"""Tokens, roles and the permission table (stand-in for WorkOS + OpenFGA).

Roles transcribe the plan's OpenFGA model: org owner > admin > member;
project reviewer > developer > viewer; org admin/owner act as reviewer on
every project of their org. Agent tokens are bound to one project and can
never approve, reject, transition or change settings (T4-04); their writes are
approved by policy unless the project requires human approval (D-09).
"""
from __future__ import annotations

import hashlib
import json
import secrets
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterator

from fastapi import Depends, Request

from . import db
from .db import Conn
from .errors import ProdoxError

ROLE_RANK = {"viewer": 1, "developer": 2, "reviewer": 3}
ORG_RANK = {"member": 1, "admin": 2, "owner": 3}
AGENT_SCOPES = ("read", "propose", "claim")
ACTION_MIN_ROLE = {"read": "viewer", "propose": "developer", "claim": "developer", "handoff": "developer"}
ACTION_SCOPE = {"read": "read", "propose": "propose", "claim": "claim", "handoff": "claim"}
HUMAN_REVIEW_ACTIONS = {"approve", "reject", "transition"}
ADMIN_ACTIONS = {"manage_members", "tokens", "import", "sync", "settings"}
OWNER_ACTIONS = {"delete_project"}
ACTION_PHRASE = {
    "read": "read this project", "propose": "propose changes", "claim": "claim tasks", "handoff": "hand off tasks",
    "approve": "approve documents", "reject": "reject proposals", "transition": "change a document's status",
    "manage_members": "manage members", "tokens": "manage tokens", "import": "import the repository",
    "sync": "sync the repository", "settings": "change project settings", "delete_project": "delete the project",
}
DEFAULT_AGENT_TTL_DAYS = 30


@dataclass(frozen=True)
class Ctx:
    actor_type: str  # human | agent
    user_id: str | None
    org_id: str
    project_id: str | None
    role: str | None  # effective project role
    scopes: tuple[str, ...]
    token_id: str
    org_role: str | None = None
    actor: str = ""  # email for humans, agent:<label> for agents


@dataclass(frozen=True)
class TokenRow:
    id: str
    org_id: str
    project_id: str | None
    user_id: str | None
    actor_type: str
    label: str
    scopes: tuple[str, ...]


def hash_token(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def can(ctx: Ctx, action: str) -> bool:
    if action in ACTION_MIN_ROLE:
        if ctx.actor_type == "agent" and ACTION_SCOPE[action] not in ctx.scopes:
            return False
        return ROLE_RANK.get(ctx.role or "", 0) >= ROLE_RANK[ACTION_MIN_ROLE[action]]
    if ctx.actor_type != "human":
        return False
    if action in HUMAN_REVIEW_ACTIONS:
        return ROLE_RANK.get(ctx.role or "", 0) >= ROLE_RANK["reviewer"]
    if action in ADMIN_ACTIONS:
        return ORG_RANK.get(ctx.org_role or "", 0) >= ORG_RANK["admin"]
    if action in OWNER_ACTIONS:
        return ORG_RANK.get(ctx.org_role or "", 0) >= ORG_RANK["owner"]
    return False


def require(ctx: Ctx, action: str) -> None:
    if not can(ctx, action):
        raise ProdoxError("FORBIDDEN", f"{ctx.actor_type} may not {ACTION_PHRASE.get(action, action.replace('_', ' '))}")


def issue_token(
    conn: Conn, org_id: str, user_id: str | None, project_id: str | None, actor_type: str,
    label: str, scopes: list[str] | None = None, ttl_days: float | None = None,
) -> tuple[str, str, float | None]:
    """Returns (raw token shown once, token id, expires_at). Only the hash is stored."""
    scopes = scopes or []
    if actor_type == "agent":
        bad = [s for s in scopes if s not in AGENT_SCOPES]
        if bad or not scopes or project_id is None:
            raise ProdoxError("INVALID_INPUT", f"agent tokens need a project and scopes within {list(AGENT_SCOPES)}")
        ttl_days = DEFAULT_AGENT_TTL_DAYS if ttl_days is None else ttl_days
    raw = "pdx_" + secrets.token_urlsafe(32)
    token_id = db.new_id("tok_")
    expires = conn.settings.clock() + ttl_days * 86400 if ttl_days else None
    conn.execute(
        "INSERT INTO tokens(id, org_id, project_id, user_id, actor_type, label, token_hash, scopes, expires_at, created_at) "
        "VALUES (?,?,?,?,?,?,?,?,?,?)",
        (token_id, org_id, project_id, user_id, actor_type, label, hash_token(raw), json.dumps(scopes), expires, conn.settings.now_iso()),
    )
    return raw, token_id, expires


def _live_token(conn: Conn, row: Any) -> TokenRow:
    """The shared revoked/expired checks for a token row found by hash or by id."""
    if not row or row["revoked"]:
        raise ProdoxError("UNAUTHENTICATED", "invalid token")
    if row["expires_at"] is not None and row["expires_at"] < conn.settings.clock():
        raise ProdoxError("UNAUTHENTICATED", "token expired")
    return TokenRow(
        row["id"], row["org_id"], row["project_id"], row["user_id"], row["actor_type"],
        row["label"], tuple(json.loads(row["scopes"])),
    )


def authenticate(conn: Conn, raw: str | None) -> TokenRow:
    if not raw:
        raise ProdoxError("UNAUTHENTICATED", "missing bearer token")
    return _live_token(conn, db.one(conn, "SELECT * FROM tokens WHERE token_hash = ?", (hash_token(raw),)))


def authenticate_by_id(conn: Conn, token_id: str) -> TokenRow:
    return _live_token(conn, db.one(conn, "SELECT * FROM tokens WHERE id = ?", (token_id,)))


def _human_identity(conn: Conn, tok: TokenRow) -> tuple[str, str | None]:
    user = db.one(conn, "SELECT email FROM users WHERE id = ?", (tok.user_id,)) if tok.user_id else None
    org_role = db.one(
        conn, "SELECT role FROM org_members WHERE org_id = ? AND user_id = ?", (tok.org_id, tok.user_id)
    )
    return (user["email"] if user else tok.label), (org_role["role"] if org_role else None)


def org_ctx(conn: Conn, tok: TokenRow) -> Ctx:
    if tok.actor_type == "agent":
        return Ctx("agent", tok.user_id, tok.org_id, tok.project_id, None, tok.scopes, tok.id, None, f"agent:{tok.label}")
    actor, org_role = _human_identity(conn, tok)
    return Ctx("human", tok.user_id, tok.org_id, None, None, (), tok.id, org_role, actor)


def resolve_ctx(conn: Conn, tok: TokenRow, project_id: str) -> Ctx:
    """Project context or FORBIDDEN. Unknown and foreign projects look identical."""
    proj = db.one(conn, "SELECT id, org_id FROM projects WHERE id = ?", (project_id,))
    if not proj or proj["org_id"] != tok.org_id:
        raise ProdoxError("FORBIDDEN", "no access to this project")
    if tok.actor_type == "agent":
        if tok.project_id != project_id:
            raise ProdoxError("FORBIDDEN", "agent token is bound to another project")
        role = "developer" if {"propose", "claim"} & set(tok.scopes) else "viewer"
        return Ctx("agent", tok.user_id, tok.org_id, project_id, role, tok.scopes, tok.id, None, f"agent:{tok.label}")
    actor, org_role = _human_identity(conn, tok)
    role = None
    if org_role in ("owner", "admin"):
        role = "reviewer"
    else:
        pm = db.one(
            conn, "SELECT role FROM project_members WHERE project_id = ? AND user_id = ?", (project_id, tok.user_id)
        )
        role = pm["role"] if pm else None
    if role is None:
        raise ProdoxError("FORBIDDEN", "no access to this project")
    return Ctx("human", tok.user_id, tok.org_id, project_id, role, (), tok.id, org_role, actor)


def visible_projects(conn: Conn, tok: TokenRow) -> list[dict[str, Any]]:
    """Projects the token can read, with the caller's role on each."""
    projects = db.rows(conn, "SELECT * FROM projects WHERE org_id = ? ORDER BY name", (tok.org_id,))
    out = []
    for p in projects:
        try:
            ctx = resolve_ctx(conn, tok, p["id"])
        except ProdoxError:
            continue
        if can(ctx, "read"):
            out.append({"id": p["id"], "org_id": p["org_id"], "name": p["name"], "profile": p["profile"],
                        "default_branch": p["default_branch"], "role": ctx.role,
                        "github_repo": p["github_repo"], "doc_scope": p["doc_scope"], "can": {"propose": can(ctx, "propose")}})
    return out


def bootstrap_org(conn: Conn, org_id: str, org_name: str, owner_email: str, owner_name: str | None = None) -> tuple[str, str]:
    """Creates the org and its first owner; returns (user id, raw owner token)."""
    if db.one(conn, "SELECT 1 AS x FROM orgs WHERE id = ?", (org_id,)):
        raise ProdoxError("CONFLICT", f"org {org_id} exists")
    with db.tx(conn):
        conn.execute("INSERT INTO orgs(id, name, created_at) VALUES (?,?,?)", (org_id, org_name, conn.settings.now_iso()))
        user_id = ensure_user(conn, owner_email, owner_name)
        conn.execute("INSERT INTO org_members(org_id, user_id, role) VALUES (?,?,'owner')", (org_id, user_id))
        raw, _, _ = issue_token(conn, org_id, user_id, None, "human", owner_email)
    return user_id, raw


def ensure_user(conn: Conn, email: str, name: str | None = None) -> str:
    email = email.strip().lower()  # one account per address, whatever the capitalisation
    row = db.one(conn, "SELECT id FROM users WHERE lower(email) = ?", (email,))
    if row:
        return row["id"]
    user_id = db.new_id("u_")
    conn.execute(
        "INSERT INTO users(id, email, name, created_at) VALUES (?,?,?,?)",
        (user_id, email, name or email.split("@")[0], conn.settings.now_iso()),
    )
    return user_id


def add_org_member(conn: Conn, org_id: str, user_id: str, role: str = "member") -> None:
    conn.execute(
        "INSERT INTO org_members(org_id, user_id, role) VALUES (?,?,?) "
        "ON CONFLICT(org_id, user_id) DO UPDATE SET role = CASE WHEN excluded.role = 'owner' OR role = 'owner' THEN 'owner' "
        "WHEN excluded.role = 'admin' OR role = 'admin' THEN 'admin' ELSE 'member' END",
        (org_id, user_id, role),
    )


def add_project_member(conn: Conn, org_id: str, project_id: str, user_id: str, role: str) -> None:
    if role not in ROLE_RANK:
        raise ProdoxError("INVALID_INPUT", f"role must be one of {sorted(ROLE_RANK)}")
    conn.execute(
        "INSERT INTO project_members(org_id, project_id, user_id, role) VALUES (?,?,?,?) "
        "ON CONFLICT(project_id, user_id) DO UPDATE SET role = excluded.role",
        (org_id, project_id, user_id, role),
    )


def create_project(
    conn: Conn, ctx: Ctx, org_id: str, name: str, profile: str = "standard",
    repo_path: str | None = None, default_branch: str = "main",
) -> dict[str, Any]:
    if ctx.org_id != org_id or ctx.actor_type != "human" or ORG_RANK.get(ctx.org_role or "", 0) < ORG_RANK["admin"]:
        raise ProdoxError("FORBIDDEN", "only org admins create projects")
    if profile not in ("standard", "enterprise", "safety"):
        raise ProdoxError("INVALID_INPUT", "profile must be standard, enterprise or safety")
    if not name.strip():
        raise ProdoxError("INVALID_INPUT", "project name is required")
    if repo_path is not None:
        resolved = Path(repo_path).resolve()
        if not any(resolved.is_relative_to(root.resolve()) for root in conn.settings.repo_roots):
            raise ProdoxError("INVALID_INPUT", "repo_path must be inside the server's repository directory or PRODOX_REPO_ROOTS")
    if db.one(conn, "SELECT 1 AS x FROM projects WHERE org_id = ? AND name = ?", (org_id, name)):
        raise ProdoxError("CONFLICT", f"project {name} exists")
    pid = db.new_id("p_")
    conn.execute(
        "INSERT INTO projects(id, org_id, name, profile, default_branch, repo_path, created_at) VALUES (?,?,?,?,?,?,?)",
        (pid, org_id, name, profile, default_branch, repo_path, conn.settings.now_iso()),
    )
    pctx = Ctx(ctx.actor_type, ctx.user_id, org_id, pid, "reviewer", (), ctx.token_id, ctx.org_role, ctx.actor)
    db.audit(conn, pctx, "create_project", pid, {"name": name, "profile": profile})
    return {"id": pid, "org_id": org_id, "name": name, "profile": profile, "default_branch": default_branch, "repo_path": repo_path}


def get_project(conn: Conn, ctx: Ctx) -> dict[str, Any]:
    proj = db.one(conn, "SELECT * FROM projects WHERE id = ? AND org_id = ?", (ctx.project_id, ctx.org_id))
    if not proj:
        raise ProdoxError("NOT_FOUND", "project not found")
    return proj


def set_project_settings(conn: Conn, ctx: Ctx, *, require_human_approval: bool) -> dict[str, Any]:
    require(ctx, "settings")
    with db.tx(conn):
        conn.execute(
            "UPDATE projects SET require_human_approval = ? WHERE id = ? AND org_id = ?",
            (int(require_human_approval), ctx.project_id, ctx.org_id),
        )
        db.audit(conn, ctx, "settings", ctx.project_id or "", {"require_human_approval": require_human_approval})
    return get_project(conn, ctx)


# ---- FastAPI dependencies -------------------------------------------------

def get_conn(request: Request) -> Iterator[Conn]:
    conn = db.connect(request.app.state.settings)
    try:
        yield conn
    finally:
        conn.close()


def bearer_token(request: Request) -> str | None:
    header = request.headers.get("authorization", "")
    scheme, _, value = header.partition(" ")
    return value.strip() if scheme.lower() == "bearer" and value.strip() else None


def token_row(request: Request, conn: Conn = Depends(get_conn)) -> TokenRow:
    return authenticate(conn, bearer_token(request))


def project_ctx(pid: str, tok: TokenRow = Depends(token_row), conn: Conn = Depends(get_conn)) -> Ctx:
    """Resolves the caller's project role; 403 before any handler work or body parsing matters."""
    ctx = resolve_ctx(conn, tok, pid)
    db.set_tenant(conn, ctx.org_id, ctx.project_id)
    return ctx
