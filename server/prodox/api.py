"""REST API (Contract owned by the prodox-mvp brief). Every `/api/projects/{pid}/...` route resolves the
caller's project role in the `project_ctx` dependency, which answers 403 before any handler work."""
from __future__ import annotations

import json
import logging
import threading
import time
import uuid
from contextlib import asynccontextmanager
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from pydantic import AfterValidator, BaseModel, Field, StringConstraints
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import accounts, agents, ai, auth, connect, db, docs, formats, github, graph, importer, ingest, scaffold, search, workspace
from .auth import Ctx, TokenRow, get_conn, project_ctx, require, token_row
from .config import Settings
from .db import Conn
from .errors import ProdoxError
from .gitio import LocalGit
from .jobs import JobRunner, get_job

log = logging.getLogger("prodox.api")
LOCAL_HOSTS = ("localhost", "127.0.0.1", "::1")
_HTTP_CODES = {401: "UNAUTHENTICATED", 403: "FORBIDDEN", 404: "NOT_FOUND", 409: "CONFLICT", 429: "RATE_LIMITED"}


class RateLimiter:
    """In-memory token bucket per credential (stand-in for Valkey)."""

    MAX_KEYS = 10_000

    def __init__(self, rate: float, burst: int, clock=time.monotonic):
        self.rate, self.burst, self.clock = rate, float(burst), clock
        self._buckets: dict[str, tuple[float, float]] = {}
        self._lock = threading.Lock()

    def allow(self, key: str) -> bool:
        now = self.clock()
        with self._lock:
            tokens, last = self._buckets.get(key, (self.burst, now))
            tokens = min(self.burst, tokens + (now - last) * self.rate)
            allowed = tokens >= 1.0
            if allowed:
                tokens -= 1.0
            if key not in self._buckets and len(self._buckets) >= self.MAX_KEYS:
                self._buckets.pop(next(iter(self._buckets)))
            self._buckets[key] = (tokens, now)
            return allowed


def _limit_key(settings: Settings, request: Request) -> str:
    """The authenticated token's id, so header spelling or junk tokens cannot mint fresh buckets; else the client IP."""
    conn = db.connect(settings)
    try:
        return "tok:" + auth.authenticate(conn, auth.bearer_token(request)).id
    except ProdoxError:
        return "ip:" + (request.client.host if request.client else "anon")
    finally:
        conn.close()


def _error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse({"error": {"code": code, "message": message}}, status_code=status)


# ---- request bodies -----------------------------------------------------------

def _no_dotdot(value: str) -> str:
    if ".." in value:
        raise ValueError("branch names must not contain '..'")
    return value


Branch = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9][A-Za-z0-9._/@+-]*$", max_length=200), AfterValidator(_no_dotdot)]


class ProjectBody(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    profile: Literal["standard", "enterprise", "safety"] = "standard"
    repo_path: str | None = None
    default_branch: str = "main"


class MemberBody(BaseModel):
    email: str = Field(min_length=3, max_length=200, pattern=r"^[^@\s]+@[^@\s]+$")
    role: Literal["viewer", "developer", "reviewer"] = "viewer"
    name: str | None = None
    org_role: Literal["member", "admin"] = "member"


class AgentTokenBody(BaseModel):
    label: str = Field(min_length=1, max_length=80)
    scopes: list[Literal["read", "propose", "claim"]] = Field(min_length=1)
    ttl_days: float | None = Field(default=None, gt=0, le=365)


class SyncBody(BaseModel):
    branch: Branch | None = None
    worktree: bool = False


class BranchBody(BaseModel):
    branch: Branch | None = None


class ProposalBody(BaseModel):
    path: str
    content: str
    task_id: str | None = None
    rationale: str = ""
    model: str | None = None
    doc_id: str | None = None
    pr: str | None = None
    branch: Branch | None = None


class RejectBody(BaseModel):
    reason: str | None = None


class TransitionBody(BaseModel):
    to: str
    branch: Branch | None = None


class TaskBody(BaseModel):
    title: str
    requirement_ids: list[str] = []
    doc_id: str | None = None
    paths: list[str] = []


class ClaimBody(BaseModel):
    paths: list[str] = []


class LeaseBody(BaseModel):
    lease_id: str = ""
    done: bool = False


class HandoffBody(BaseModel):
    task_id: str
    summary: str
    done: list[str] = []
    next_steps: list[str] = []


class JunitBody(BaseModel):
    junit: str


class SettingsBody(BaseModel):
    require_human_approval: bool


class AskBody(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    branch: str | None = None


# ---- routes ------------------------------------------------------------------

router = APIRouter(prefix="/api")
P = "/projects/{pid}"


@router.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@router.get("/me")
def me(tok: TokenRow = Depends(token_row), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    ctx = auth.org_ctx(conn, tok)
    user = db.one(conn, "SELECT name FROM users WHERE id = ?", (tok.user_id,)) if tok.user_id and tok.actor_type == "human" else None
    return {"actor_type": ctx.actor_type, "actor": ctx.actor, "name": user["name"] if user else None, "org_id": ctx.org_id, "org_role": ctx.org_role,
            "scopes": list(ctx.scopes), "project_id": tok.project_id, "projects": auth.visible_projects(conn, tok)}


@router.get("/projects")
def projects(tok: TokenRow = Depends(token_row), conn: Conn = Depends(get_conn)) -> list[dict[str, Any]]:
    return auth.visible_projects(conn, tok)


@router.post("/orgs/{org}/projects")
def create_project(org: str, body: ProjectBody, tok: TokenRow = Depends(token_row), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    ctx = auth.org_ctx(conn, tok)
    return auth.create_project(conn, ctx, org, body.name, body.profile, body.repo_path, body.default_branch)


def _project_view(ctx: Ctx, p: dict[str, Any]) -> dict[str, Any]:
    return {"id": p["id"], "name": p["name"], "profile": p["profile"], "default_branch": p["default_branch"], "role": ctx.role,
            "actor_type": ctx.actor_type, "require_human_approval": bool(p["require_human_approval"]),
            "github_repo": p["github_repo"], "doc_scope": p["doc_scope"], "default_format": p["default_format"],
            "can": {**{a: auth.can(ctx, a) for a in ("propose", "approve", "transition", "sync", "import", "settings")},
                    "publish": ctx.actor_type == "human" and auth.can(ctx, "propose") and bool(p["repo_path"])}}


@router.get(P)
def project_detail(ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    return _project_view(ctx, auth.get_project(conn, ctx))


@router.patch(P + "/settings")
def project_settings(body: SettingsBody, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    return _project_view(ctx, auth.set_project_settings(conn, ctx, require_human_approval=body.require_human_approval))


@router.get(P + "/branches")
def branches(ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> list[dict[str, Any]]:
    require(ctx, "read")
    return db.rows(conn, "SELECT branch, head_commit, synced_at FROM t_branches ORDER BY branch")


@router.post(P + "/members")
def add_member(pid: str, body: MemberBody, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    require(ctx, "manage_members")
    with db.tx(conn):
        user_id = auth.ensure_user(conn, body.email, body.name)
        auth.add_org_member(conn, ctx.org_id, user_id, body.org_role)
        auth.add_project_member(conn, ctx.org_id, pid, user_id, body.role)
        raw, token_id, _ = auth.issue_token(conn, ctx.org_id, user_id, None, "human", body.email)
        db.audit(conn, ctx, "add_member", user_id, {"email": body.email, "role": body.role})
    return {"user_id": user_id, "email": body.email, "role": body.role, "token": raw, "token_id": token_id}


@router.post(P + "/agent-tokens")
def agent_token(pid: str, body: AgentTokenBody, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    require(ctx, "tokens")
    with db.tx(conn):
        raw, token_id, expires = auth.issue_token(conn, ctx.org_id, ctx.user_id, pid, "agent", body.label, list(body.scopes), body.ttl_days)
        db.audit(conn, ctx, "create_agent_token", token_id, {"label": body.label, "scopes": body.scopes})
    return {"token": raw, "token_id": token_id, "expires_at": expires, "scopes": body.scopes, "project_id": pid}


def _jobs(request: Request) -> JobRunner:
    return request.app.state.jobs


@router.post(P + "/sync")
def sync(body: SyncBody, request: Request, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    require(ctx, "sync")
    return _jobs(request).submit(conn, ctx, "sync", lambda c, cx: ingest.sync_project(c, cx, body.branch, body.worktree))


@router.post(P + "/import")
def import_repo(body: BranchBody, request: Request, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    require(ctx, "import")
    return _jobs(request).submit(conn, ctx, "import", lambda c, cx: importer.import_project(c, cx, body.branch))


@router.get(P + "/jobs/{job_id}")
def job(job_id: str, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    require(ctx, "read")
    return get_job(conn, ctx, job_id)


@router.post(P + "/proposals")
def propose(body: ProposalBody, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    return agents.propose(conn, ctx, **body.model_dump())


@router.get(P + "/proposals")
def proposals(state: str | None = "pending", ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> list[dict[str, Any]]:
    return agents.list_proposals(conn, ctx, state or None)


@router.get(P + "/proposals/{proposal_id}")
def proposal(proposal_id: str, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    return agents.get_proposal(conn, ctx, proposal_id)


@router.post(P + "/proposals/{proposal_id}/approve")
def approve(proposal_id: str, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    return agents.approve(conn, ctx, proposal_id)


@router.post(P + "/proposals/{proposal_id}/reject")
def reject(proposal_id: str, body: RejectBody, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    return agents.reject(conn, ctx, proposal_id, body.reason)


@router.post(P + "/docs/{doc_id}/transition")
def transition(doc_id: str, body: TransitionBody, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    return agents.transition(conn, ctx, doc_id, body.to, body.branch)


@router.get(P + "/tasks")
def tasks(state: str | None = None, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> list[dict[str, Any]]:
    return agents.list_tasks(conn, ctx, state)


@router.post(P + "/tasks")
def create_task(body: TaskBody, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    return agents.create_task(conn, ctx, body.title, body.requirement_ids, body.doc_id, body.paths)


@router.post(P + "/tasks/generate")
def generate_tasks(body: BranchBody, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    return {"created": scaffold.generate_tasks(conn, ctx, body.branch)}


@router.post(P + "/tasks/{task_id}/claim")
def claim(task_id: str, body: ClaimBody, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    return agents.claim(conn, ctx, None if task_id == "next" else task_id, body.paths)


@router.post(P + "/tasks/{task_id}/heartbeat")
def heartbeat(task_id: str, body: LeaseBody, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    return agents.heartbeat(conn, ctx, task_id, body.lease_id)


@router.post(P + "/tasks/{task_id}/release")
def release(task_id: str, body: LeaseBody, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    return agents.release(conn, ctx, task_id, body.lease_id, body.done)


@router.post(P + "/handoffs")
def handoff(body: HandoffBody, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    return agents.write_handoff(conn, ctx, body.task_id, body.summary, body.done, body.next_steps)


@router.post(P + "/test-results")
def test_results(body: JunitBody, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    return scaffold.record_junit(conn, ctx, body.junit)


@router.post(P + "/connect-agents")
def connect_agents(ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    require(ctx, "tokens")
    name = auth.get_project(conn, ctx)["name"]
    db.audit(conn, ctx, "connect_agents", name)
    return {"files": scaffold.agent_files(name)}


@router.get(P + "/docs")
def list_docs(branch: str | None = None, status: str | None = None, type: str | None = None,
              ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> list[dict[str, Any]]:
    return docs.list_docs(conn, ctx, branch, status, type)


@router.get(P + "/docs/{doc_id}")
def get_doc(doc_id: str, branch: str | None = None, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    return docs.get_doc(conn, ctx, doc_id, branch)


@router.get(P + "/docs/{doc_id}/outline")
def doc_outline(doc_id: str, branch: str | None = None, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    return {"doc_id": doc_id, "outline": search.outline(docs.get_doc(conn, ctx, doc_id, branch)["body"])}


def _csv(value: str | None) -> list[str] | None:
    return [v for v in (value or "").split(",") if v.strip()] or None


@router.get(P + "/search")
def do_search(q: str = Query(min_length=1, max_length=500), branch: str | None = None, k: int = Query(8, ge=1, le=50),
              include_drafts: bool = False, include_history: bool = False, type: str | None = None,
              path_prefix: str | None = None, owner: str | None = None, tags: str | None = None,
              audience: str | None = None, language: str | None = None, version: str | None = None,
              explain: bool = False,
              ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    require(ctx, "read")
    branch = branch or auth.get_project(conn, ctx)["default_branch"]
    filters = search.SearchFilters(type, path_prefix, owner, _csv(tags), _csv(audience), language, _csv(version))
    return {"query": q, "branch": branch,
            "results": search.search(conn, ctx, q, branch, k, include_drafts, include_history, filters, explain=explain)}


@router.post(P + "/ask")
def ask(body: AskBody, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    return ai.answer(conn, ctx, body.question, body.branch)


@router.get(P + "/answer-context")
def answer_context(q: str = Query(min_length=1, max_length=500), k: int = Query(6, ge=1, le=20),
                   budget: int = Query(3000, ge=200, le=100_000), branch: str | None = None,
                   ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    require(ctx, "read")
    return search.section_pack(conn, ctx, q, branch or auth.get_project(conn, ctx)["default_branch"], k, budget)


@router.get(P + "/review-queue")
def review_queue(branch: str | None = None, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> list[dict[str, Any]]:
    return importer.review_queue(conn, ctx, branch)


@router.get(P + "/decisions")
def decisions(status: str = "approved", branch: str | None = None, ctx: Ctx = Depends(project_ctx),
              conn: Conn = Depends(get_conn)) -> list[dict[str, Any]]:
    return agents.list_decisions(conn, ctx, status, branch)


@router.get(P + "/gap-report")
def gap_report(branch: str | None = None, profile: str | None = None, ctx: Ctx = Depends(project_ctx),
               conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    return importer.gap_report(conn, ctx, branch, profile)


@router.get(P + "/trace")
def trace(branch: str | None = None, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> list[dict[str, Any]]:
    return scaffold.trace_matrix(conn, ctx, branch)


@router.get(P + "/context-pack")
def context_pack(task_id: str, budget_tokens: int = Query(4000, ge=200, le=100_000), branch: str | None = None,
                 ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    return ai.context_pack(conn, ctx, task_id, budget_tokens, branch)


@router.get(P + "/impact")
def impact(doc_id: str, tok: TokenRow = Depends(token_row), ctx: Ctx = Depends(project_ctx),
           conn: Conn = Depends(get_conn)) -> list[dict[str, str]]:
    return importer.impact(conn, tok, ctx, doc_id)


@router.get(P + "/export")
def export(branch: str | None = None, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> Response:
    return Response(docs.export_zip(conn, ctx, branch), media_type="application/zip",
                    headers={"Content-Disposition": 'attachment; filename="prodox-export.zip"'})


@router.get(P + "/audit")
def audit_log(ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> Response:
    require(ctx, "settings")
    lines = (json.dumps(r, default=str) for r in db.rows(conn, "SELECT * FROM t_audit ORDER BY id"))
    return Response("\n".join(lines) + "\n", media_type="application/x-ndjson")


# ---- watcher (stand-in for the push webhook) ---------------------------------

class Watcher(threading.Thread):
    """Polls `git rev-parse` for every synced branch and queues a sync when the head moves (< 60 s)."""

    def __init__(self, settings: Settings, jobs: JobRunner):
        super().__init__(name="prodox-watcher", daemon=True)
        self.settings, self.jobs, self.stop_event = settings, jobs, threading.Event()

    def run(self) -> None:
        while not self.stop_event.wait(self.settings.watch_seconds):
            try:
                self.poll()
            except Exception:  # the watcher must survive transient errors but never hide them
                log.exception("watcher poll failed")

    def poll(self) -> None:
        conn = db.connect(self.settings)
        try:
            for p in db.rows(conn, "SELECT * FROM projects WHERE repo_path IS NOT NULL"):
                git = LocalGit(p["repo_path"])
                if not git.exists():
                    continue
                db.set_tenant(conn, p["org_id"], p["id"])
                known = {b["branch"]: b["head_commit"] for b in db.rows(conn, "SELECT branch, head_commit FROM t_branches")}
                known.setdefault(p["default_branch"], None)
                ctx = Ctx("human", None, p["org_id"], p["id"], "reviewer", (), "watcher", "admin", "watcher")
                for branch, old in known.items():
                    head = git.rev_parse(branch)
                    if head and head != old:
                        self.jobs.submit(conn, ctx, "sync", lambda c, cx, b=branch: ingest.sync_project(c, cx, b))
        finally:
            conn.close()


def create_app(settings: Settings | None = None, watcher: bool = False) -> FastAPI:
    settings = settings or Settings.from_env()
    jobs = JobRunner(settings)
    limiter = RateLimiter(settings.rate_rps, settings.rate_burst)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        thread = Watcher(settings, jobs) if watcher and settings.watch_seconds > 0 else None
        if thread:
            thread.start()
        yield
        if thread:
            thread.stop_event.set()
        jobs.shutdown()

    app = FastAPI(title="Pro-Dox", version="0.1.0", lifespan=lifespan)
    app.state.settings, app.state.jobs = settings, jobs
    app.state.login_guard = accounts.LoginGuard()
    app.include_router(router)
    app.include_router(accounts.router)
    app.include_router(github.router)
    app.include_router(formats.router)
    app.include_router(connect.router)
    app.include_router(graph.router)
    app.include_router(workspace.router)

    @app.exception_handler(ProdoxError)
    async def prodox_error(_: Request, exc: ProdoxError) -> JSONResponse:
        return _error(exc.status, exc.code, exc.message)

    @app.exception_handler(RequestValidationError)
    async def validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
        detail = "; ".join(f"{'.'.join(str(p) for p in e['loc'][1:])}: {e['msg']}" for e in exc.errors()[:5])
        return _error(422, "INVALID_INPUT", detail)

    @app.exception_handler(StarletteHTTPException)
    async def http_error(_: Request, exc: StarletteHTTPException) -> JSONResponse:
        return _error(exc.status_code, _HTTP_CODES.get(exc.status_code, "INVALID_INPUT"), str(exc.detail))

    @app.middleware("http")
    async def guard(request: Request, call_next):
        started = time.perf_counter()
        request_id = request.headers.get("x-request-id") or uuid.uuid4().hex[:12]
        if request.method != "OPTIONS" and request.url.path != "/api/health":
            if not limiter.allow(await run_in_threadpool(_limit_key, settings, request)):
                return _error(429, "RATE_LIMITED", "too many requests")
        response = await call_next(request)
        response.headers["X-Request-Id"] = request_id
        log.info("%s %s %s %.1fms rid=%s", request.method, request.url.path, response.status_code,
                 (time.perf_counter() - started) * 1000, request_id)
        return response

    # A web page on another site can resolve its own name to 127.0.0.1 (DNS rebinding); refuse any Host that is not ours.
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=[*LOCAL_HOSTS, *settings.allowed_hosts])
    app.add_middleware(CORSMiddleware, allow_origins=list(settings.cors_origins), allow_methods=["*"], allow_headers=["Authorization", "Content-Type"])
    return app


app = create_app()
