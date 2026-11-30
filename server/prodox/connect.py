"""Connect an AI agent to a project: MCP config snippets and the list of connected agents."""
from __future__ import annotations

import json
import re
import shutil
import sqlite3
import sys
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from . import auth, db
from .auth import Ctx, get_conn, project_ctx, require
from .config import Settings
from .db import Conn
from .errors import ProdoxError

router = APIRouter(prefix="/api")
P = "/projects/{pid}"
UV_INSTALL_URL = "https://docs.astral.sh/uv/getting-started/installation/"
MCP_TOKEN_SCOPES = ["read", "propose", "claim"]
TOUCH_BUSY_SECONDS = 0.2
ASK = "Ask: Use the Pro-Dox tools to find the setup steps and cite sources"


def mcp_entry(settings: Settings, project_id: str, token: str) -> dict[str, Any]:
    uv = shutil.which("uv")
    if not uv:
        raise ProdoxError("NOT_FOUND", f"uv is not on PATH; install it from {UV_INSTALL_URL}")
    return {"command": uv, "args": ["--directory", str(Path(__file__).resolve().parents[1]), "run", "prodox", "mcp"],
            "env": {"PRODOX_TOKEN": token, "PRODOX_DATA_DIR": str(settings.data_dir), "PRODOX_PROJECT": project_id}}


def server_name(project_name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", project_name.lower()).strip("-")[:40].strip("-")
    return f"prodox-{slug}" if slug else "prodox"


def touch_token(settings: Settings, token_id: str, tool: str) -> None:
    """Records that an agent token just used a tool, best effort. It uses its own connection with a short
    busy timeout so a long write elsewhere (an import, a sync) never stalls a read-only tool call."""
    try:
        conn = sqlite3.connect(settings.db_path, timeout=TOUCH_BUSY_SECONDS, isolation_level=None)
        try:
            conn.execute("UPDATE tokens SET last_used_at = ?, last_tool = ? WHERE id = ?", (settings.now_iso(), tool, token_id))
        finally:
            conn.close()
    except sqlite3.OperationalError as exc:
        print(f"prodox: could not record token use: {exc}", file=sys.stderr)


def _quote(arg: str) -> str:
    return f'"{arg}"' if "\\" in arg or " " in arg else arg


def snippet(client: str, name: str, entry: dict[str, Any]) -> tuple[str, str, str, list[str]]:
    """Returns (language, text, where to paste it, ordered steps)."""
    if client == "claude":
        env = entry["env"]
        # npm's claude.ps1 shim makes PowerShell swallow a bare `--`; a double-quoted "--" survives it and also
        # works in Git Bash, Command Prompt (which keeps single quotes) and claude.exe. On other systems the plain form is what people expect.
        separator = '"--"' if sys.platform == "win32" else "--"
        text = (f'claude mcp add {name} --scope user --env PRODOX_TOKEN={env["PRODOX_TOKEN"]} '
                f'--env "PRODOX_DATA_DIR={env["PRODOX_DATA_DIR"]}" --env PRODOX_PROJECT={env["PRODOX_PROJECT"]} '
                f'{separator} "{entry["command"]}" {" ".join(_quote(a) for a in entry["args"])}')
        return ("shell", text, "Any terminal (PowerShell, Command Prompt, Git Bash, Terminal)",
                ["Paste and press Enter", "Restart Claude Code or run /mcp", ASK])
    if client == "cursor":
        text = json.dumps({"mcpServers": {name: {"type": "stdio", **entry}}}, indent=2)
        return ("json", text, "~/.cursor/mcp.json (Windows: %USERPROFILE%\\.cursor\\mcp.json)",
                ["Open or create that file", "If the file already has mcpServers, add only the inner entry",
                 "Restart Cursor", ASK])
    text = json.dumps({"mcpServers": {name: entry}}, indent=2)
    if client == "antigravity":
        return ("json", text, "Antigravity > MCP servers > Copy Config File Path, then open that file",
                ["Open the config file", "If it already has mcpServers, add only the inner entry",
                 "Restart Antigravity", ASK])
    return ("json", text, "Your app's MCP settings (any client that reads mcpServers JSON)",
            ["Paste it into your app's MCP settings", "If it already has mcpServers, add only the inner entry",
             "Restart the app", ASK])


class McpConfigBody(BaseModel):
    client: Literal["claude", "cursor", "antigravity", "other"]


def _only_people(ctx: Ctx) -> None:
    if ctx.actor_type != "human":
        raise ProdoxError("FORBIDDEN", "only people connect agents")
    require(ctx, "tokens")


@router.post(P + "/mcp-config")
def create_mcp_config(body: McpConfigBody, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    _only_people(ctx)
    name = server_name(auth.get_project(conn, ctx)["name"])
    with db.tx(conn):
        raw, token_id, expires = auth.issue_token(
            conn, ctx.org_id, ctx.user_id, ctx.project_id, "agent", f"mcp:{body.client}", MCP_TOKEN_SCOPES)
        # Building the entry inside the transaction means a missing uv rolls the new key back.
        language, text, where, steps = snippet(body.client, name, mcp_entry(conn.settings, ctx.project_id, raw))
        db.audit(conn, ctx, "connect_agent", token_id, {"client": body.client})
    return {"token_id": token_id, "expires_at": expires, "server_name": name, "client": body.client,
            "language": language, "snippet": text, "where": where, "steps": steps}


@router.get(P + "/agent-connections")
def list_agent_connections(ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    require(ctx, "read")
    found = db.rows(
        conn,
        "SELECT id, label, created_at, last_used_at, last_tool, expires_at FROM tokens "
        "WHERE org_id = ? AND project_id = ? AND actor_type = 'agent' AND revoked = 0 "
        "AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC, rowid DESC",
        (ctx.org_id, ctx.project_id, conn.settings.clock()),
    )
    return {
        "can_manage": ctx.actor_type == "human" and auth.can(ctx, "tokens"),
        "uv_found": bool(shutil.which("uv")),
        "connections": [
            {"token_id": r["id"], "label": r["label"], "client": r["label"][4:] if r["label"].startswith("mcp:") else None,
             "created_at": r["created_at"], "last_used_at": r["last_used_at"], "last_tool": r["last_tool"],
             "expires_at": r["expires_at"]}
            for r in found
        ],
    }


@router.delete(P + "/agent-connections/{token_id}")
def disconnect_agent(token_id: str, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, bool]:
    _only_people(ctx)
    with db.tx(conn):
        cur = conn.execute(
            "UPDATE tokens SET revoked = 1 WHERE id = ? AND project_id = ? AND org_id = ? AND actor_type = 'agent' AND revoked = 0",
            (token_id, ctx.project_id, ctx.org_id),
        )
        if cur.rowcount == 0:
            raise ProdoxError("NOT_FOUND", "agent connection not found")
        db.audit(conn, ctx, "disconnect_agent", token_id)
    return {"revoked": True}
