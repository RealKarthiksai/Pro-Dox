"""`prodox` command line. Admin commands (bootstrap, token, backup, restore) act on the local data directory
directly, as the owner of the machine. Project commands authenticate with PRODOX_TOKEN like any other client."""
from __future__ import annotations

import argparse
import dataclasses
import getpass
import json
import os
import shlex
import shutil
import sys
from pathlib import Path
from typing import Any

from . import accounts, auth, db, docs, importer, ingest, scaffold
from .config import Settings
from .errors import ProdoxError


def _emit(data: Any) -> None:
    print(json.dumps(data, indent=2, default=str), flush=True)


def _project_ctx(settings: Settings, project: str) -> tuple[db.Conn, auth.Ctx]:
    token = os.environ.get("PRODOX_TOKEN")
    conn = db.connect(settings)
    try:
        tok = auth.authenticate(conn, token)
        ctx = auth.resolve_ctx(conn, tok, project)
    except ProdoxError:
        conn.close()
        raise
    db.set_tenant(conn, ctx.org_id, ctx.project_id)
    return conn, ctx


def _cmd_serve(args: argparse.Namespace, settings: Settings) -> int:
    import uvicorn

    from . import collab
    from .api import create_app

    if args.demo:
        seeded = _seed(settings)
        _emit(seeded)
    if args.host not in ("0.0.0.0", "::"):
        # Serving on a specific address: requests naming that address are ours too.
        settings = dataclasses.replace(settings, allowed_hosts=(*settings.allowed_hosts, args.host))
    app = create_app(settings, watcher=True)
    collab.install(app, settings)
    uvicorn.run(app, host=args.host, port=args.port, log_level="info", access_log=False)  # collab tickets ride in WS URLs
    return 0


def _seed(settings: Settings) -> dict:
    from .demo import seed_demo, seed_pending_change

    seeded = seed_demo(settings)
    seed_pending_change(settings, seeded)
    return seeded


def _cmd_mcp(args: argparse.Namespace, settings: Settings) -> int:
    from .mcp_server import main as mcp_main

    mcp_main()
    return 0


MCP_CLIENTS = ("claude", "cursor", "antigravity")
MCP_TOKEN_SCOPES = ["read", "propose", "claim"]


def _mcp_server_entry(settings: Settings, project_id: str, token: str) -> dict[str, Any]:
    uv = shutil.which("uv")
    if not uv:
        raise ProdoxError("NOT_FOUND", "uv is not on PATH; install it from https://docs.astral.sh/uv/getting-started/installation/")
    return {"command": uv, "args": ["--directory", str(Path(__file__).resolve().parents[1]), "run", "prodox", "mcp"],
            "env": {"PRODOX_TOKEN": token, "PRODOX_DATA_DIR": str(settings.data_dir), "PRODOX_PROJECT": project_id}}


def _cmd_mcp_config(args: argparse.Namespace, settings: Settings) -> int:
    """Prints ready-to-paste MCP client config. Nothing is written to disk: the snippets contain a token."""
    conn = db.connect(settings)
    try:
        projects = db.rows(conn, "SELECT id, org_id FROM projects WHERE id = ? OR name = ?", (args.project, args.project))
        if not projects:
            raise ProdoxError("NOT_FOUND", f"project {args.project!r} not found")
        if len(projects) > 1:
            raise ProdoxError("INVALID_INPUT", f"project name {args.project!r} is ambiguous; pass the project id")
        project_id = projects[0]["id"]
        if args.token:
            auth.authenticate(conn, args.token)
            token = args.token
        else:
            token, _, _ = auth.issue_token(conn, projects[0]["org_id"], None, project_id, "agent", "mcp", MCP_TOKEN_SCOPES)
    finally:
        conn.close()
    entry = _mcp_server_entry(settings, project_id, token)
    shared = json.dumps({"mcpServers": {"prodox": entry}}, indent=2)
    wanted = MCP_CLIENTS if args.client == "all" else (args.client,)
    sections = {
        "claude": "# Claude Code: run once (bash/zsh quoting; on Windows run it from Git Bash)\n"
                  f"claude mcp add-json prodox {shlex.quote(json.dumps(entry))} --scope user",
        "cursor": "# Cursor: save as ~/.cursor/mcp.json (all projects) or .cursor/mcp.json (one repo; it holds a token, do not commit it)\n"
                  + shared,
        "antigravity": "# Antigravity: save as ~/.gemini/config/mcp_config.json, or use Copy Config File Path in Antigravity's MCP panel\n"
                       + shared,
    }
    print("\n\n".join(sections[c] for c in wanted), flush=True)
    return 0


def _cmd_bootstrap(args: argparse.Namespace, settings: Settings) -> int:
    conn = db.connect(settings)
    try:
        user_id, token = auth.bootstrap_org(conn, args.org, args.org, args.owner_email)
    finally:
        conn.close()
    _emit({"org": args.org, "owner": args.owner_email, "user_id": user_id, "token": token})
    return 0


def _cmd_token_create(args: argparse.Namespace, settings: Settings) -> int:
    conn = db.connect(settings)
    try:
        if args.agent:
            if not args.project:
                raise ProdoxError("INVALID_INPUT", "--project is required for agent tokens")
            proj = db.one(conn, "SELECT org_id FROM projects WHERE id = ?", (args.project,))
            if not proj:
                raise ProdoxError("NOT_FOUND", "project not found")
            raw, token_id, expires = auth.issue_token(conn, proj["org_id"], None, args.project, "agent", args.label or "agent",
                                                      args.scopes.split(","), args.ttl_days)
        else:
            user = db.one(conn, "SELECT id FROM users WHERE lower(email) = ?", (accounts.normalize_email(args.email),))
            member = db.one(conn, "SELECT 1 AS x FROM org_members WHERE org_id = ? AND user_id = ?", (args.org, user["id"])) if user else None
            if not member:
                raise ProdoxError("NOT_FOUND", "user is not a member of that org")
            raw, token_id, expires = auth.issue_token(conn, args.org, user["id"], None, "human", args.email)
    finally:
        conn.close()
    _emit({"token": raw, "token_id": token_id, "expires_at": expires})
    return 0


def _cmd_sync(args: argparse.Namespace, settings: Settings) -> int:
    conn, ctx = _project_ctx(settings, args.project)
    try:
        auth.require(ctx, "sync")
        _emit(ingest.sync_project(conn, ctx, args.branch, args.worktree))
    finally:
        conn.close()
    return 0


def _cmd_import(args: argparse.Namespace, settings: Settings) -> int:
    conn, ctx = _project_ctx(settings, args.project)
    try:
        _emit(importer.import_project(conn, ctx, args.branch))
    finally:
        conn.close()
    return 0


def _cmd_lint(args: argparse.Namespace, settings: Settings) -> int:
    report = ingest.lint_tree(Path(args.path))
    errors = 0
    for path, issues in report.items():
        for i in issues:
            print(f"{path}: {i['level']}: [{i['code']}] {i['message']}")
            errors += i["level"] == "error"
    print(f"{len(report)} documents checked, {errors} errors")
    return 1 if errors else 0


def _cmd_scaffold(args: argparse.Namespace, settings: Settings) -> int:
    files = scaffold.write_scaffold(Path(args.dir), args.name, args.profile)
    _emit({"dir": str(Path(args.dir).resolve()), "files": files})
    return 0


def _cmd_drift(args: argparse.Namespace, settings: Settings) -> int:
    drifted = ingest.drift_check(args.repo, args.base, args.head)
    for d in drifted:
        print(f"{d['doc_id']} ({d['doc_path']}): linked code {d['code_link']} changed but the document did not")
    print(f"{len(drifted)} drifted documents")
    return 1 if drifted else 0


def _cmd_release_check(args: argparse.Namespace, settings: Settings) -> int:
    conn, ctx = _project_ctx(settings, args.project)
    try:
        xml = Path(args.junit).read_text(encoding="utf-8")
        result = scaffold.release_check(conn, ctx, xml)
    finally:
        conn.close()
    _emit(result)
    return result["exit_code"]


def _cmd_export(args: argparse.Namespace, settings: Settings) -> int:
    conn, ctx = _project_ctx(settings, args.project)
    try:
        Path(args.out).write_bytes(docs.export_zip(conn, ctx, args.branch))
    finally:
        conn.close()
    print(f"wrote {args.out}")
    return 0


def _cmd_audit_export(args: argparse.Namespace, settings: Settings) -> int:
    conn, ctx = _project_ctx(settings, args.project)
    try:
        auth.require(ctx, "settings")
        for row in db.rows(conn, "SELECT * FROM t_audit ORDER BY id"):
            print(json.dumps(row, default=str))
    finally:
        conn.close()
    return 0


def _cmd_set_password(args: argparse.Namespace, settings: Settings) -> int:
    conn = db.connect(settings)
    try:
        user = db.one(conn, "SELECT id FROM users WHERE lower(email) = ?", (accounts.normalize_email(args.email),))
        if not user:
            raise ProdoxError("NOT_FOUND", f"no user {args.email}")
        password = getpass.getpass("New password: ")
        if password != getpass.getpass("Repeat password: "):
            raise ProdoxError("INVALID_INPUT", "passwords do not match")
        accounts.set_password(conn, user["id"], password)
    finally:
        conn.close()
    print(f"password set for {args.email}; they now sign in with email and password")
    return 0


def _cmd_backup(args: argparse.Namespace, settings: Settings) -> int:
    db.backup(settings, Path(args.out))
    print(f"backup written to {args.out}")
    return 0


def _cmd_restore(args: argparse.Namespace, settings: Settings) -> int:
    db.restore(settings, Path(args.file))
    print(f"restored from {args.file}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="prodox", description="Pro-Dox: Git-backed docs for people and AI agents")
    sub = p.add_subparsers(dest="command", required=True)

    def add(name: str, fn, help_: str) -> argparse.ArgumentParser:
        sp = sub.add_parser(name, help=help_)
        sp.set_defaults(fn=fn)
        return sp

    s = add("serve", _cmd_serve, "run the API (and the push watcher)")
    s.add_argument("--demo", action="store_true", help="seed org acme with sample projects and print tokens")
    s.add_argument("--host", default="127.0.0.1")
    s.add_argument("--port", type=int, default=8000)
    add("mcp", _cmd_mcp, "run the MCP server over stdio (PRODOX_TOKEN, PRODOX_DATA_DIR); agents bring their own LLM through it")
    m = add("mcp-config", _cmd_mcp_config, "print MCP config for Claude Code, Cursor and Antigravity (mints an agent token)")
    m.add_argument("--project", required=True, help="project id or name")
    m.add_argument("--client", choices=["all", *MCP_CLIENTS], default="all")
    m.add_argument("--token", help="existing agent token to embed instead of minting one")
    b = add("bootstrap", _cmd_bootstrap, "create an org and print its owner token")
    b.add_argument("--org", required=True)
    b.add_argument("--owner-email", required=True)
    t = add("token", _cmd_token_create, "create a token (use: token create ...)")
    t.add_argument("action", choices=["create"])
    t.add_argument("--org")
    t.add_argument("--email")
    t.add_argument("--agent", action="store_true")
    t.add_argument("--project")
    t.add_argument("--label")
    t.add_argument("--scopes", default="read")
    t.add_argument("--ttl-days", type=float, default=None)
    for name, fn, help_ in (("sync", _cmd_sync, "sync docs from Git"), ("import", _cmd_import, "import an existing repo")):
        sp = add(name, fn, help_)
        sp.add_argument("--project", required=True)
        sp.add_argument("--branch")
        if name == "sync":
            sp.add_argument("--worktree", action="store_true", help="read the filesystem instead of committed content")
    lint = add("lint", _cmd_lint, "lint documents (exit 1 on errors)")
    lint.add_argument("path")
    sc = add("scaffold", _cmd_scaffold, "create the docs skeleton for a new repo")
    sc.add_argument("dir")
    sc.add_argument("--profile", choices=list(scaffold.PROFILES), default="standard")
    sc.add_argument("--name", required=True)
    d = add("drift", _cmd_drift, "CI: docs whose linked code changed between two commits (exit 1 on drift)")
    d.add_argument("--base", required=True)
    d.add_argument("--head", required=True)
    d.add_argument("--repo", default=".")
    r = add("release-check", _cmd_release_check, "approved requirements need a passing test")
    r.add_argument("--junit", required=True)
    r.add_argument("--project", required=True)
    e = add("export", _cmd_export, "export all documents as Markdown (zip)")
    e.add_argument("--project", required=True)
    e.add_argument("--out", default="prodox-export.zip")
    e.add_argument("--branch")
    a = add("audit-export", _cmd_audit_export, "print the audit log as JSON lines")
    a.add_argument("--project", required=True)
    pw = add("set-password", _cmd_set_password, "give a user a password (they leave the sign-in picker)")
    pw.add_argument("email")
    bk = add("backup", _cmd_backup, "write a consistent copy of the database")
    bk.add_argument("out")
    rs = add("restore", _cmd_restore, "restore the database from a backup")
    rs.add_argument("file")
    return p


def main(argv: list[str] | None = None) -> None:
    args = build_parser().parse_args(argv)
    try:
        code = args.fn(args, Settings.from_env())
    except ProdoxError as exc:
        print(str(exc), file=sys.stderr)
        code = 1
    raise SystemExit(code)
