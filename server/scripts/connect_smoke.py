"""Connect-your-agent smoke test over real stdio.

Run from `server/`:  uv run python scripts/connect_smoke.py  ->  prints "CONNECT OK".
Creates a Cursor key through the REST API, launches the exact command/args/env it printed, calls a tool,
and checks the connections list shows that tool as the last one used.
"""
from __future__ import annotations

import asyncio
import json
import os
import shutil
import tempfile
from pathlib import Path

from fastapi.testclient import TestClient
from mcp import Client, StdioServerParameters

from prodox.api import create_app
from prodox.config import Settings
from prodox.demo import seed_demo


def check(cond: bool, message: str) -> None:
    if not cond:
        raise SystemExit(f"CONNECT FAIL: {message}")
    print(f"  ok  {message}")


async def call_search(entry: dict) -> None:
    # The child's environment is an allow-list: the printed env plus what the OS needs to start a process.
    env = dict(entry["env"])
    for key in ("SYSTEMROOT", "PATH", "TEMP", "TMP", "HOME", "USERPROFILE"):
        if key in os.environ:
            env[key] = os.environ[key]
    params = StdioServerParameters(command=entry["command"], args=entry["args"], env=env)
    async with Client(params) as client:
        found = await client.call_tool("search_docs", {"query": "REQ-104"})
        check(not found.is_error and found.structured_content["results"], "search_docs works with the key from the snippet")


def main() -> None:
    work = Path(tempfile.mkdtemp(prefix="prodox-connect-"))
    try:
        settings = Settings(data_dir=work / "data")
        seeded = seed_demo(settings)
        pid = seeded["projects"]["sample"]
        headers = {"Authorization": f"Bearer {seeded['tokens']['alice']}"}
        with TestClient(create_app(settings), base_url="http://localhost") as api:
            created = api.post(f"/api/projects/{pid}/mcp-config", headers=headers, json={"client": "cursor"})
            check(created.status_code == 200, "creates a Cursor connection key")
            body = created.json()
            entry = json.loads(body["snippet"])["mcpServers"][body["server_name"]]
            before = api.get(f"/api/projects/{pid}/agent-connections", headers=headers).json()
            check(any(c["token_id"] == body["token_id"] and c["last_used_at"] is None for c in before["connections"]),
                  "the new key is waiting for its first use")
            asyncio.run(call_search(entry))
            after = api.get(f"/api/projects/{pid}/agent-connections", headers=headers).json()
            mine = next(c for c in after["connections"] if c["token_id"] == body["token_id"])
            check(mine["last_tool"] == "search_docs", "the list shows search_docs as the last tool used")
        print("CONNECT OK")
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
