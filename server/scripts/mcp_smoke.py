"""MCP smoke test over real stdio.

Run from `server/`:  uv run python scripts/mcp_smoke.py  ->  prints "MCP OK".
Launches `python -m prodox mcp` as a child process with an agent token, as an MCP host would.
"""
from __future__ import annotations

import asyncio
import os
import shutil
import sys
import tempfile
from pathlib import Path

from mcp import Client, StdioServerParameters

from prodox.config import Settings
from prodox.demo import seed_demo

EXPECTED_TOOLS = {"search_docs", "get_doc", "get_context_pack", "list_decisions", "propose_change", "claim_task", "heartbeat_task",
                  "release_task", "write_handoff", "get_answer_context"}


def check(cond: bool, message: str) -> None:
    if not cond:
        raise SystemExit(f"MCP FAIL: {message}")
    print(f"  ok  {message}")


async def run(data_dir: Path, agent_token: str) -> None:
    # The child's environment is an allow-list: pass only what the server needs.
    env = {"PRODOX_TOKEN": agent_token, "PRODOX_DATA_DIR": str(data_dir)}
    for key in ("SYSTEMROOT", "PATH", "TEMP", "TMP", "HOME", "USERPROFILE"):
        if key in os.environ:
            env[key] = os.environ[key]
    params = StdioServerParameters(command=sys.executable, args=["-m", "prodox", "mcp"], env=env)
    async with Client(params) as client:
        tools = {t.name for t in (await client.list_tools()).tools}
        check(tools == EXPECTED_TOOLS, f"lists the 10 tools ({len(tools)} found)")
        found = await client.call_tool("search_docs", {"query": "REQ-104"})
        first = found.structured_content["results"][0]
        check(not found.is_error and first["doc_id"] == "REQ-104" and first["status"] and first["trust"],
              f"search_docs returns hits with status/trust ({first['status']}/{first['trust']})")
        foreign = await client.call_tool("get_doc", {"doc_id": "other:REQ-900"})
        text = " ".join(getattr(c, "text", "") for c in foreign.content)
        check(foreign.is_error and "FORBIDDEN" in text, "get_doc on another project's doc returns FORBIDDEN")


def main() -> None:
    work = Path(tempfile.mkdtemp(prefix="prodox-mcp-"))
    try:
        seeded = seed_demo(Settings(data_dir=work / "data"))
        asyncio.run(run(work / "data", seeded["agent_token"]))
        print("MCP OK")
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
