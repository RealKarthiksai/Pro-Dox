"""Sign in with GitHub, repo cards, open/refresh/publish (local-first: saves are local commits, Publish pushes).

The GitHub token lives only in `data_dir/secrets/github-<user>.json` (0600). It never appears in logs, errors,
responses, argv or a repository: git receives it through `GIT_CONFIG_*` environment variables.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import secrets
import shutil
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from . import auth, db, ingest
from .accounts import _SESSION_DAYS, hash_password
from .auth import Ctx, TokenRow, get_conn, project_ctx, require, token_row
from .config import Settings
from .db import Conn
from .errors import ProdoxError
from .gitio import GitError, LocalGit, clone_bare

PAT_GUIDE_URL = "https://github.com/settings/personal-access-tokens/new"
API_VERSION = "2026-03-10"
_NAME_RE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$")
_USER_ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")
DEVICE_TTL = 900
_MAX_DEVICES = 100
_MAX_PAGES = 10


# ---- token storage -------------------------------------------------------------

def _token_path(settings: Settings, user_id: str) -> Path:
    if not _USER_ID_RE.match(user_id):
        raise ProdoxError("INVALID_INPUT", "bad user id")
    return settings.data_dir / "secrets" / f"github-{user_id}.json"


def save_token(settings: Settings, user_id: str, token: str, login: str, source: str) -> None:
    path = _token_path(settings, user_id)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump({"token": token, "login": login, "source": source}, f)


def load_token(settings: Settings, user_id: str | None) -> dict[str, str] | None:
    if not user_id:
        return None
    path = _token_path(settings, user_id)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) and isinstance(data.get("token"), str) else None


def delete_token(settings: Settings, user_id: str) -> None:
    _token_path(settings, user_id).unlink(missing_ok=True)


def git_env(token: str | None) -> dict[str, str] | None:
    """Git config through the environment (git >= 2.31) so the token never reaches argv or .git/config."""
    if not token:
        return None
    basic = base64.b64encode(f"x-access-token:{token}".encode()).decode()
    return {"GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "http.extraHeader",
            "GIT_CONFIG_VALUE_0": f"Authorization: Basic {basic}", "GIT_TERMINAL_PROMPT": "0"}


def token_from_gh(settings: Settings) -> str | None:
    """`gh auth token` when the GitHub CLI is installed and signed in."""
    exe = shutil.which("gh") if settings.github_use_gh else None
    if not exe:
        return None
    try:
        proc = subprocess.run([exe, "auth", "token"], capture_output=True, timeout=10, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return None
    token = proc.stdout.decode("utf-8", "replace").strip()
    return token if proc.returncode == 0 and token else None


# ---- HTTP ------------------------------------------------------------------------

def _http(req: urllib.request.Request) -> Any:
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:  # noqa: S310 - URLs come from settings only
            raw = resp.read()
    except urllib.error.HTTPError as exc:
        if exc.code == 401:
            raise ProdoxError("UNAUTHENTICATED", "GitHub did not accept the sign-in; sign in with GitHub again") from None
        if exc.code in (403, 404):
            raise ProdoxError("FORBIDDEN", "GitHub says this account cannot use that repository") from None
        raise ProdoxError("UPSTREAM", f"GitHub answered {exc.code}") from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise ProdoxError("UPSTREAM", "could not reach GitHub; check the internet connection") from None
    try:
        return json.loads(raw or b"null")
    except ValueError:
        raise ProdoxError("UPSTREAM", "GitHub sent an unreadable answer") from None


class GitHubClient:
    def __init__(self, settings: Settings, token: str):
        self.settings, self._token = settings, token

    def _call(self, method: str, path: str, body: dict[str, Any] | None = None) -> Any:
        req = urllib.request.Request(
            self.settings.github_api + path, method=method,
            data=json.dumps(body).encode() if body is not None else None,
            headers={"Accept": "application/vnd.github+json", "Authorization": f"Bearer {self._token}",
                     "X-GitHub-Api-Version": API_VERSION, "Content-Type": "application/json",
                     "User-Agent": "Pro-Dox"},
        )
        return _http(req)

    def user(self) -> dict[str, Any]:
        return self._call("GET", "/user")

    def repos(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for page in range(1, _MAX_PAGES + 1):
            batch = self._call("GET", f"/user/repos?per_page=100&sort=updated&page={page}")
            out += batch or []
            if not batch or len(batch) < 100:
                break
        return out

    def create_pull(self, full_name: str, title: str, head: str, base: str, body: str) -> str:
        res = self._call("POST", f"/repos/{full_name}/pulls", {"title": title, "head": head, "base": base, "body": body})
        return str(res.get("html_url") or "")


def _form(settings: Settings, path: str, fields: dict[str, str]) -> dict[str, Any]:
    req = urllib.request.Request(
        settings.github_web + path, method="POST", data=urllib.parse.urlencode(fields).encode(),
        headers={"Accept": "application/json", "User-Agent": "Pro-Dox"},
    )
    res = _http(req)
    return res if isinstance(res, dict) else {}


# ---- device flow (device_code stays server-side) ---------------------------------

_devices: dict[str, dict[str, Any]] = {}
_devices_lock = threading.Lock()


def device_start(settings: Settings) -> dict[str, Any]:
    res = _form(settings, "/login/device/code", {"client_id": settings.github_client_id or "", "scope": "repo"})
    if "device_code" not in res:
        raise ProdoxError("UPSTREAM", "GitHub did not start the sign-in; try again or paste a token")
    device_id = secrets.token_urlsafe(16)
    now = time.monotonic()
    ttl = min(int(res.get("expires_in") or DEVICE_TTL), DEVICE_TTL)
    with _devices_lock:
        for k in [k for k, v in _devices.items() if v["expires"] < now]:
            del _devices[k]
        if len(_devices) >= _MAX_DEVICES:
            raise ProdoxError("RATE_LIMITED", "too many sign-ins in progress; wait a minute")
        _devices[device_id] = {"code": res["device_code"], "expires": now + ttl, "interval": int(res.get("interval") or 5)}
    return {"device_id": device_id, "user_code": res.get("user_code"), "verification_uri": res.get("verification_uri"),
            "interval": int(res.get("interval") or 5)}


def device_poll(settings: Settings, device_id: str) -> str | dict[str, Any]:
    """The access token once the person approved, else `{"pending": True, "interval": n}`."""
    with _devices_lock:
        entry = _devices.get(device_id)
    if not entry or entry["expires"] < time.monotonic():
        raise ProdoxError("CONFLICT", "this sign-in code expired; click Sign in with GitHub again")
    res = _form(settings, "/login/oauth/access_token", {
        "client_id": settings.github_client_id or "", "device_code": entry["code"],
        "grant_type": "urn:ietf:params:oauth:grant-type:device_code"})
    if isinstance(res.get("access_token"), str):
        with _devices_lock:
            _devices.pop(device_id, None)
        return res["access_token"]
    error = res.get("error")
    if error == "slow_down":
        entry["interval"] += 5
    if error in ("authorization_pending", "slow_down"):
        return {"pending": True, "interval": entry["interval"]}
    with _devices_lock:
        _devices.pop(device_id, None)
    if error == "access_denied":
        raise ProdoxError("FORBIDDEN", "sign-in was cancelled on GitHub")
    raise ProdoxError("CONFLICT", "this sign-in code expired; click Sign in with GitHub again")


# ---- Pro-Dox identity ---------------------------------------------------------------

def _finish_login(conn: Conn, settings: Settings, gh_token: str, source: str) -> dict[str, str]:
    user = GitHubClient(settings, gh_token).user()
    login = str(user.get("login") or "")
    if not login or "id" not in user:
        raise ProdoxError("UPSTREAM", "GitHub did not say who you are")
    name = str(user.get("name") or login)
    email = f"{user['id']}+{login}@users.noreply.github.com"
    org = db.one(conn, "SELECT id FROM orgs ORDER BY created_at, rowid LIMIT 1")
    if org is None:
        user_id, _ = auth.bootstrap_org(conn, "o_local", "My docs", email, name)
        org_id = "o_local"
    else:
        org_id = org["id"]
        with db.tx(conn):
            first = not db.one(conn, "SELECT 1 AS x FROM org_members m JOIN users u ON u.id = m.user_id "
                                     "WHERE m.org_id = ? AND u.email LIKE '%@users.noreply.github.com'", (org_id,))
            user_id = auth.ensure_user(conn, email, name)
            auth.add_org_member(conn, org_id, user_id, "admin" if first else "member")
    with db.tx(conn):
        # A random, never-shown password keeps GitHub accounts off the passwordless "Who are you?" picker.
        conn.execute("UPDATE users SET password_hash = ? WHERE id = ? AND password_hash IS NULL",
                     (hash_password(secrets.token_urlsafe(32)), user_id))
        raw, _, _ = auth.issue_token(conn, org_id, user_id, None, "human", "github sign-in", ttl_days=_SESSION_DAYS)
        db.audit(conn, auth.Ctx("human", user_id, org_id, None, None, (), None, None, email), "github_login", user_id,
                 {"login": login, "source": source})
    save_token(settings, user_id, gh_token, login, source)
    return {"token": raw, "name": name}


def _human(tok: TokenRow) -> None:
    if tok.actor_type != "human":
        raise ProdoxError("FORBIDDEN", "only people can use GitHub sign-in")


def _gh_token(settings: Settings, user_id: str | None) -> str:
    saved = load_token(settings, user_id)
    if not saved:
        raise ProdoxError("UNAUTHENTICATED", "sign in with GitHub first")
    return saved["token"]


def _safe_name(value: str) -> str:
    if not _NAME_RE.match(value) or value.endswith(".git") or ".." in value:
        raise ProdoxError("INVALID_INPUT", "not a valid GitHub owner or repository name")
    return value


def _open_project(
    conn: Conn, request: Request, tok: TokenRow, name: str, repo_dir: Path, github_repo: str | None,
) -> dict[str, Any]:
    """Register a bare clone as a plain-Markdown project and start the sync job (no generated docs)."""
    ctx = auth.org_ctx(conn, tok)
    git = LocalGit(repo_dir)
    with db.tx(conn):
        proj = auth.create_project(conn, ctx, tok.org_id, name, "standard", str(repo_dir), git.default_branch())
        conn.execute("UPDATE projects SET github_repo = ?, doc_scope = 'all' WHERE id = ?", (github_repo, proj["id"]))
        auth.add_project_member(conn, tok.org_id, proj["id"], tok.user_id, "reviewer")
    pctx = auth.resolve_ctx(conn, tok, proj["id"])
    db.set_tenant(conn, pctx.org_id, pctx.project_id)
    job = request.app.state.jobs.submit(conn, pctx, "sync", lambda c, cx: ingest.sync_project(c, cx, None))
    return {"project_id": proj["id"], "job_id": job["id"]}


# ---- routes ------------------------------------------------------------------------

router = APIRouter(prefix="/api")


class LoginBody(BaseModel):
    method: Literal["auto", "pat"] = "auto"
    token: str | None = Field(default=None, max_length=500)


class PollBody(BaseModel):
    device_id: str = Field(min_length=1, max_length=100)


class FolderBody(BaseModel):
    path: str = Field(min_length=1, max_length=1000)


class PublishBody(BaseModel):
    doc_id: str = Field(min_length=1, max_length=200)


def _settings(request: Request) -> Settings:
    return request.app.state.settings


@router.get("/github/status")
def status(request: Request) -> dict[str, Any]:
    s = _settings(request)
    return {"gh_available": bool(s.github_use_gh and shutil.which("gh")), "device_flow": bool(s.github_client_id),
            "pat_guide_url": PAT_GUIDE_URL}


@router.post("/github/login")
def login(body: LoginBody, request: Request, conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    s = _settings(request)
    if body.method == "pat":
        if not body.token or not body.token.strip():
            raise ProdoxError("INVALID_INPUT", "paste the token from GitHub")
        return _finish_login(conn, s, body.token.strip(), "pat")
    if s.github_client_id:
        return device_start(s)
    gh = token_from_gh(s)
    if gh:
        return _finish_login(conn, s, gh, "gh")
    return {"need_pat": True, "pat_guide_url": PAT_GUIDE_URL}


@router.post("/github/login/poll")
def login_poll(body: PollBody, request: Request, conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    s = _settings(request)
    res = device_poll(s, body.device_id)
    return res if isinstance(res, dict) else _finish_login(conn, s, res, "device")


@router.get("/github/repos")
def repos(request: Request, tok: TokenRow = Depends(token_row), conn: Conn = Depends(get_conn)) -> list[dict[str, Any]]:
    _human(tok)
    s = _settings(request)
    listed = GitHubClient(s, _gh_token(s, tok.user_id)).repos()
    opened = {r["github_repo"].lower(): r for r in db.rows(
        conn, "SELECT id, github_repo, default_branch FROM projects WHERE org_id = ? AND github_repo IS NOT NULL", (tok.org_id,))}
    out = []
    for r in listed:
        full = str(r.get("full_name") or "")
        proj = opened.get(full.lower())
        count = None
        if proj:
            db.set_tenant(conn, tok.org_id, proj["id"])
            count = db.one(conn, "SELECT COUNT(*) AS n FROM t_docs WHERE branch = ? AND tombstoned = 0 AND source != 'generated'",
                           (proj["default_branch"],))["n"]
        out.append({"full_name": full, "name": r.get("name"), "description": r.get("description"),
                    "language": r.get("language"), "private": bool(r.get("private")), "updated_at": r.get("updated_at"),
                    "default_branch": r.get("default_branch"), "project_id": proj["id"] if proj else None,
                    "docs_count": count})
    db.set_tenant(conn, None, None)
    return out


@router.post("/github/repos/{owner}/{repo}/open")
def open_repo(owner: str, repo: str, request: Request, tok: TokenRow = Depends(token_row),
              conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    _human(tok)
    s = _settings(request)
    full = f"{_safe_name(owner)}/{_safe_name(repo)}"
    # GitHub names are case-insensitive: Octo/Hello-Docs is the same repo as octo/hello-docs.
    existing = db.one(conn, "SELECT id FROM projects WHERE org_id = ? AND lower(github_repo) = lower(?)", (tok.org_id, full))
    if existing:
        auth.resolve_ctx(conn, tok, existing["id"])  # FORBIDDEN unless the caller may read it
        return {"project_id": existing["id"], "job_id": None}
    dest = s.repos_dir / "github" / owner.lower() / f"{repo.lower()}.git"
    if not LocalGit(dest).exists():
        try:
            clone_bare(f"{s.github_git_base}/{full}.git", dest, git_env(_gh_token(s, tok.user_id)))
        except GitError:
            shutil.rmtree(dest, ignore_errors=True)
            raise ProdoxError("UPSTREAM", f"could not download {full} from GitHub") from None
    return _open_project(conn, request, tok, full, dest, full)


@router.post("/folders")
def add_folder(body: FolderBody, request: Request, tok: TokenRow = Depends(token_row),
               conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    _human(tok)
    src = Path(body.path.strip().strip('"')).expanduser().resolve()
    if not src.is_dir():
        raise ProdoxError("INVALID_INPUT", "that folder does not exist")
    if not LocalGit(src).exists():
        raise ProdoxError("INVALID_INPUT", "This folder is not a Git repository yet")
    key = hashlib.sha256(str(src).encode("utf-8")).hexdigest()[:10]
    dest = _settings(request).repos_dir / "folders" / f"{src.name or 'folder'}-{key}.git"
    name = f"{src.name or 'folder'} ({key[:4]})"
    existing = db.one(conn, "SELECT id FROM projects WHERE org_id = ? AND repo_path = ?", (tok.org_id, str(dest)))
    if existing:
        auth.resolve_ctx(conn, tok, existing["id"])
        return {"project_id": existing["id"], "job_id": None}
    if not LocalGit(dest).exists():
        try:
            clone_bare(str(src), dest)
        except GitError as exc:
            shutil.rmtree(dest, ignore_errors=True)
            raise ProdoxError("INVALID_INPUT", f"could not copy that repository: {exc}") from None
    return _open_project(conn, request, tok, name, dest, None)


P = "/projects/{pid}"


@router.post(P + "/refresh")
def refresh(request: Request, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    require(ctx, "sync")
    s = _settings(request)
    proj, git = ingest.project_git(conn, ctx)
    env = git_env(_gh_token(s, ctx.user_id)) if proj["github_repo"] else None

    def run(c: Conn, cx: Ctx) -> dict[str, Any]:
        git.fetch_branch(proj["default_branch"], env)
        return ingest.sync_project(c, cx)

    return request.app.state.jobs.submit(conn, ctx, "refresh", run)


@router.get(P + "/publish-state")
def publish_state(doc_id: str, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    """Whether the doc has a saved change not yet sent to GitHub (or the folder's repository)."""
    require(ctx, "read")
    p = db.one(conn, "SELECT state, pr_ref, published_url FROM t_proposals WHERE doc_id = ? ORDER BY rid DESC LIMIT 1", (doc_id,))
    return {"unpublished": bool(p and p["state"] == "approved" and p["pr_ref"] and p["published_url"] is None),
            "pending": bool(p and p["state"] == "pending")}


@router.post(P + "/publish")
def publish(body: PublishBody, request: Request, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    if ctx.actor_type != "human":
        raise ProdoxError("FORBIDDEN", "only people publish to GitHub")
    require(ctx, "propose")
    s = _settings(request)
    proj, git = ingest.project_git(conn, ctx)
    p = db.one(conn, "SELECT * FROM t_proposals WHERE doc_id = ? ORDER BY rid DESC LIMIT 1", (body.doc_id,))
    if not p:
        raise ProdoxError("CONFLICT", "Nothing to publish yet: save a change first")
    if p["state"] == "pending":
        raise ProdoxError("CONFLICT", "Waiting for review")
    if p["state"] != "approved" or not p["pr_ref"]:
        raise ProdoxError("CONFLICT", "The latest change was not accepted, so there is nothing to publish")
    env = git_env(_gh_token(s, ctx.user_id)) if proj["github_repo"] else None
    try:
        git.push_branch(p["pr_ref"], env)
    except GitError:
        raise ProdoxError("UPSTREAM", "could not send the change to the remote repository") from None
    url = p["published_url"]
    if not proj["github_repo"]:
        url = ""  # folder projects: pushed, no pull request; "" marks it published
        with db.tx(conn):
            conn.execute("UPDATE proposals SET published_url = '' WHERE id = ? AND org_id = ? AND project_id = ?",
                         (p["id"], ctx.org_id, ctx.project_id))
            db.audit(conn, ctx, "publish", p["id"], {"doc_id": p["doc_id"], "branch": p["pr_ref"]})
    elif not url:
        url = GitHubClient(s, _gh_token(s, ctx.user_id)).create_pull(
            proj["github_repo"], f"docs: update {p['path']}", p["pr_ref"], proj["default_branch"],
            f"Edited in Pro-Dox ({p['doc_id']}).")
        with db.tx(conn):
            conn.execute("UPDATE proposals SET published_url = ? WHERE id = ? AND org_id = ? AND project_id = ?",
                         (url, p["id"], ctx.org_id, ctx.project_id))
            db.audit(conn, ctx, "publish", p["id"], {"doc_id": p["doc_id"], "url": url})
    return {"url": url or None, "branch": p["pr_ref"]}
