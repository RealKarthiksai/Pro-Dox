"""Live co-editing smoke test against a real `prodox serve --demo` process.

Two people (rita, dave) join the REQ-105 room over y-websocket, type different lines at the same time, see each
other's text, and dave saves the merged text as a proposal.

Run from `server/`:  uv run python scripts/collab_smoke.py   ->  prints "COLLAB OK" and exits 0.
"""
from __future__ import annotations

import asyncio
import http.client
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlencode

from pycrdt import Doc, Provider, Text
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed

from prodox.collab import apply_edits

HOST, PORT = "127.0.0.1", 8766
DOC = "REQ-105"
LINES = {"rita": "Rita typed this line at the end.", "dave": "Dave typed this line under the title."}


def call(method: str, path: str, token: str, body: Any = None) -> tuple[int, Any]:
    conn = http.client.HTTPConnection(HOST, PORT, timeout=60)
    try:
        conn.request(method, path, json.dumps(body) if body is not None else None,
                     {"Content-Type": "application/json", "Authorization": f"Bearer {token}"})
        resp = conn.getresponse()
        raw = resp.read()
        return resp.status, (json.loads(raw) if raw else None)
    finally:
        conn.close()


def check(cond: bool, message: str) -> None:
    if not cond:
        raise SystemExit(f"FAIL: {message}")
    print(f"  ok  {message}")


class WsChannel:
    """A `websockets` client connection as a pycrdt Channel."""

    def __init__(self, ws: ClientConnection, path: str) -> None:
        self._ws, self._path = ws, path

    @property
    def path(self) -> str:
        return self._path

    def __aiter__(self) -> WsChannel:
        return self

    async def __anext__(self) -> bytes:
        return await self.recv()

    async def send(self, message: bytes) -> None:
        await self._ws.send(message)

    async def recv(self) -> bytes:
        try:
            message = await self._ws.recv()
        except ConnectionClosed:
            raise StopAsyncIteration from None
        return message if isinstance(message, bytes) else message.encode("utf-8")


def read_seed(proc: subprocess.Popen[str]) -> dict[str, Any]:
    """`serve --demo` prints the seeded tokens as indented JSON before uvicorn starts."""
    lines: list[str] = []
    assert proc.stdout is not None
    for line in proc.stdout:
        lines.append(line)
        if line.rstrip() == "}":
            return json.loads("".join(lines))
    raise SystemExit("FAIL: server exited before printing demo tokens")


def wait_healthy() -> None:
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        try:
            conn = http.client.HTTPConnection(HOST, PORT, timeout=2)
            conn.request("GET", "/api/health")
            if conn.getresponse().status == 200:
                return
        except OSError:
            time.sleep(0.3)
    raise SystemExit("FAIL: server did not become healthy")


def type_after(doc: Doc, anchor: str, insert: str) -> None:
    text = doc.get("content", type=Text)
    current = str(text)
    at = current.index(anchor) + len(anchor)
    apply_edits(doc, text, current, [(at, at, insert)])


async def co_edit(seed: dict[str, Any]) -> None:
    pid, tokens = seed["projects"]["sample"], seed["tokens"]
    docs: dict[str, Doc] = {}
    async with asyncio.TaskGroup() as tg:
        ready = {who: asyncio.Event() for who in LINES}
        done = asyncio.Event()

        async def editor(who: str) -> None:
            status, t = await asyncio.to_thread(call, "POST", f"/api/projects/{pid}/collab/{DOC}/ticket", tokens[who], {"branch": "main"})
            check(status == 200, f"{who} gets a room ticket")
            query = urlencode({"branch": "main", "ticket": t["ticket"], "seed": t["seed"]})
            url = f"ws://{HOST}:{PORT}/api/collab/{pid}/{quote(DOC, safe='')}?{query}"
            async with connect(url, max_size=None) as ws:
                doc = docs[who] = Doc()
                async with Provider(doc, WsChannel(ws, url)) as provider:
                    await asyncio.wait_for(provider.synced.wait(), 15)
                    ready[who].set()
                    await asyncio.gather(*(e.wait() for e in ready.values()))
                    if who == "rita":
                        type_after(doc, "between attempts.", "\n\n" + LINES["rita"])
                    else:
                        type_after(doc, "# Retry failed charges", "\n\n" + LINES["dave"])
                    await done.wait()

        for who in LINES:
            tg.create_task(editor(who))
        await asyncio.wait_for(asyncio.gather(*(e.wait() for e in ready.values())), 30)
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            texts = [str(d.get("content", type=Text)) for d in docs.values()]
            if all(t.count(line) == 1 for t in texts for line in LINES.values()) and texts[0] == texts[1]:
                break
            await asyncio.sleep(0.1)
        check(all(t.count(line) == 1 for t in texts for line in LINES.values()), "both editors see both lines exactly once")
        check(texts[0] == texts[1], "both editors converge on the same text")

        status, saved = await asyncio.to_thread(call, "POST", f"/api/projects/{pid}/collab/{DOC}/save", tokens["dave"],
                                                {"branch": "main", "rationale": "co-edited"})
        check(status == 200 and saved["state"] in ("pending", "approved"), f"dave saves the room as a proposal ({status})")
        done.set()

    status, prop = call("GET", f"/api/projects/{pid}/proposals/{saved['id']}", tokens["rita"])
    check(status == 200 and all(prop["content"].count(line) == 1 for line in LINES.values()),
          "the proposal holds both lines once")


def main() -> int:
    data_dir = Path(tempfile.mkdtemp(prefix="prodox-collab-"))
    log_path = data_dir / "server.log"
    env = {**os.environ, "PRODOX_DATA_DIR": str(data_dir / "data"), "PRODOX_LLM_PROVIDER": "none", "PYTHONIOENCODING": "utf-8"}
    with open(log_path, "w", encoding="utf-8") as log:
        proc = subprocess.Popen([sys.executable, "-m", "prodox", "serve", "--demo", "--host", HOST, "--port", str(PORT)],
                                stdout=subprocess.PIPE, stderr=log, text=True, encoding="utf-8", env=env)
        try:
            seed = read_seed(proc)
            wait_healthy()
            asyncio.run(co_edit(seed))
        except BaseException:
            proc.terminate()
            proc.wait(10)
            print(log_path.read_text(encoding="utf-8")[-4000:], file=sys.stderr)
            raise
        proc.terminate()
        proc.wait(10)
    shutil.rmtree(data_dir, ignore_errors=True)
    print("COLLAB OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
