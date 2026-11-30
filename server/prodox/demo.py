"""`serve --demo`: seed org acme, four users, projects `sample` and `other`, then sync both."""
from __future__ import annotations

import shutil
from pathlib import Path

from . import auth, db, ingest
from .config import Settings
from .gitio import init_repo
from .schema import canonicalize, serialize

SAMPLE_REPO = Path(__file__).resolve().parents[2] / "examples" / "sample-repo"
ORG = "acme"
USERS = {  # name -> (email, project role on `sample`)
    "alice": ("alice@acme.test", None),  # org owner
    "rita": ("rita@acme.test", "reviewer"),
    "dave": ("dave@acme.test", "developer"),
    "victor": ("victor@acme.test", "viewer"),
}


def copy_repo(src: Path, dest: Path) -> Path:
    shutil.copytree(src, dest, ignore=shutil.ignore_patterns(".git", "__pycache__", "node_modules"))
    return dest


def _other_repo(dest: Path) -> Path:
    def doc(rel: str, fm: dict, body: str) -> None:
        path = dest / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(serialize(canonicalize(fm), body), encoding="utf-8", newline="\n")

    doc("docs/requirements/REQ-900.md",
        {"id": "REQ-900", "type": "requirement", "title": "Export reports", "status": "approved", "owner": "reports-team", "version": 1,
         "priority": "should", "verification": "test", "acceptance": ["A report of 10000 rows is exported in under 30 seconds"]},
        "# Export reports\n\n## Requirement\n\nThe reporting service shall export a report of 10000 rows within 30 seconds.\n")
    doc("docs/requirements/REQ-901.md",
        {"id": "REQ-901", "type": "requirement", "title": "Bill exported reports", "status": "draft", "owner": "reports-team", "version": 1,
         "priority": "could", "verification": "test", "acceptance": ["Each export creates 1 invoice"],
         "links": {"depends_on": ["sample:REQ-104"]}},
        "# Bill exported reports\n\n## Requirement\n\nThe reporting service shall create exactly 1 invoice for each exported report.\n")
    return dest


def seed_demo(settings: Settings) -> dict:
    conn = db.connect(settings)
    try:
        if db.one(conn, "SELECT 1 AS x FROM orgs WHERE id = ?", (ORG,)):
            owner_id = auth.ensure_user(conn, USERS["alice"][0])
            owner_token, _, _ = auth.issue_token(conn, ORG, owner_id, None, "human", USERS["alice"][0])
        else:
            _, owner_token = auth.bootstrap_org(conn, ORG, "Acme", USERS["alice"][0])
        tokens = {"alice": owner_token}
        octx = auth.org_ctx(conn, auth.authenticate(conn, owner_token))
        repos = settings.repos_dir
        projects: dict[str, str] = {}
        for name, builder in (("sample", lambda p: copy_repo(SAMPLE_REPO, p)), ("other", _other_repo)):
            row = db.one(conn, "SELECT id FROM projects WHERE org_id = ? AND name = ?", (ORG, name))
            if row:
                projects[name] = row["id"]
                continue
            repo = repos / name
            if not repo.exists():
                builder(repo)
                init_repo(repo, "Initial commit")
            projects[name] = auth.create_project(conn, octx, ORG, name, "standard", str(repo))["id"]
        for name, (email, role) in USERS.items():
            if role is None:
                continue
            user_id = auth.ensure_user(conn, email)
            auth.add_org_member(conn, ORG, user_id, "member")
            auth.add_project_member(conn, ORG, projects["sample"], user_id, role)
            tokens[name], _, _ = auth.issue_token(conn, ORG, user_id, None, "human", email)
        agent_token, _, _ = auth.issue_token(conn, ORG, None, projects["sample"], "agent", "demo-agent", ["read", "propose", "claim"])
        tok = auth.authenticate(conn, owner_token)
        for pid in projects.values():
            ctx = auth.resolve_ctx(conn, tok, pid)
            db.set_tenant(conn, ctx.org_id, ctx.project_id)
            ingest.sync_project(conn, ctx)
        return {"org": ORG, "projects": projects, "tokens": tokens, "agent_token": agent_token}
    finally:
        conn.close()


PENDING_DOC = "API-001"
PENDING_LINE = "- `POST /invoices/{id}/refund` refunds a charged invoice."


def seed_pending_change(settings: Settings, seeded: dict) -> None:
    """One change from dave left waiting for review, so a fresh demo has something to approve.

    Held pending without touching the project's approval policy; skipped if one is already waiting."""
    from . import agents, docs

    conn = db.connect(settings)
    try:
        tok = auth.authenticate(conn, seeded["tokens"]["dave"])
        ctx = auth.resolve_ctx(conn, tok, seeded["projects"]["sample"])
        db.set_tenant(conn, ctx.org_id, ctx.project_id)
        if db.one(conn, "SELECT 1 AS x FROM t_proposals WHERE doc_id = ? AND state = 'pending'", (PENDING_DOC,)):
            return
        doc = docs.get_doc(conn, ctx, PENDING_DOC)
        content = doc["raw"].replace("reads one invoice.", f"reads one invoice.\n{PENDING_LINE}", 1)
        agents.propose(conn, ctx, path=doc["path"], content=content, rationale="Document the refund endpoint", hold=True)
    finally:
        conn.close()
