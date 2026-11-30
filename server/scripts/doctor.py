"""Check the local toolchain and AI setup.

Run from `server/`:  uv run python scripts/doctor.py
Prints DOCTOR OK, DOCTOR WARN (only optional parts missing; exit 0) or DOCTOR FAIL (git, uv or node missing; exit 1).
"""
from __future__ import annotations

import platform
import re
import shutil
import socket
import subprocess
import sys

from prodox import providers
from prodox.config import Settings

WINDOWS = platform.system() == "Windows"
MIN_NODE = (20, 9)


def _fix(winget_id: str, brew: str, other: str) -> str:
    if WINDOWS:
        return f"winget install --id {winget_id} -e"
    return f"brew install {brew}" if platform.system() == "Darwin" else other


def _node_version() -> tuple[int, ...] | None:
    exe = shutil.which("node")
    if not exe:
        return None
    out = subprocess.run([exe, "--version"], capture_output=True, text=True, timeout=10, check=False).stdout
    match = re.match(r"v(\d+)\.(\d+)", out.strip())
    return (int(match[1]), int(match[2])) if match else None


def _in_use(port: int) -> bool:
    # `localhost` tries IPv6 and IPv4: a dev server bound to only one of them still counts as busy.
    try:
        socket.create_connection(("localhost", port), timeout=0.3).close()
        return True
    except OSError:
        pass
    with socket.socket() as s:
        try:
            s.bind(("127.0.0.1", port))
        except OSError:
            return True
    return False


def _first_free_port(low: int, high: int) -> int | None:
    return next((p for p in range(low, high + 1) if not _in_use(p)), None)


def main() -> int:
    settings = Settings.from_env()
    required_missing = optional_missing = 0

    def report(ok: bool, label: str, fix: str, required: bool = False) -> None:
        nonlocal required_missing, optional_missing
        print(f"  {'ok     ' if ok else 'missing'}  {label}" + ("" if ok else f"   fix: {fix}"))
        if not ok:
            required_missing += required
            optional_missing += not required

    report(bool(shutil.which("git")), "git", _fix("Git.Git", "git", "install git with your package manager"), required=True)
    report(bool(shutil.which("uv")), "uv", _fix("astral-sh.uv", "uv", "see https://docs.astral.sh/uv/getting-started/installation/"), required=True)
    node = _node_version()
    report(node is not None and node >= MIN_NODE, "node >= 20.9", _fix("OpenJS.NodeJS.LTS", "node", "install Node 20+ from https://nodejs.org"), required=True)
    report(bool(shutil.which("npm")), "npm", "comes with Node", required=False)

    if settings.llm_provider in ("ollama", "auto") or settings.embedder == "ollama":
        model = settings.answer_model
        has_model = providers.ollama_has_model(settings.ollama_url, model)
        try:
            providers.http_json(f"{settings.ollama_url}/api/tags", timeout=providers.PROBE_TIMEOUT)
            reachable = True
        except (OSError, ValueError):
            reachable = False
        report(reachable, f"Ollama reachable at {settings.ollama_url} (optional: AI answers)",
               _fix("Ollama.Ollama", "ollama", "see https://ollama.com/download") + " then start Ollama")
        report(has_model, f"answer model {model} (optional)", f"ollama pull {model}")
    else:
        print("  ok       AI: extractive answers; agents bring their own LLM over MCP")

    api, web = _first_free_port(8000, 8010), _first_free_port(3000, 3010)
    report(api is not None, f"free API port in 8000-8010 (first: {api})", "stop a process using ports 8000-8010", required=True)
    report(web is not None, f"free reader port in 3000-3010 (first: {web})", "stop a process using ports 3000-3010", required=True)

    if required_missing:
        print("DOCTOR FAIL")
        return 1
    print("DOCTOR WARN" if optional_missing else "DOCTOR OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
