"""Offline stand-in for the GitHub API, OAuth device flow and git remotes (pytest + Playwright).

Serves /user, /user/repos, POST /repos/{o}/{r}/pulls, /login/device/code and /login/oauth/access_token,
accepting only the token `test-token`. Git remotes are bare repos under `<root>/git/<owner>/<repo>.git`;
point PRODOX_GITHUB_GIT_BASE at `<root>/git`.

    uv run python scripts/fake_github.py --port 8799 --root %TEMP%\\fg
"""
from __future__ import annotations

import argparse
import json
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs

from prodox.gitio import init_repo

TOKEN = "test-token"
OWNER = "octo"
USER = {"id": 4242, "login": OWNER, "name": "Octo Cat"}
REPOS = {
    "hello-docs": {
        "private": False, "language": "Python", "description": "Docs for the hello service",
        "files": {
            "README.md": "# Hello docs\n\nWelcome to the hello service. Run `make start` to begin.\n",
            "docs/guide.md": "# Setup guide\n\nInstall the zebra toolkit, then run the setup script.\n",
            "app.py": "def hello():\n    return 'hi'\n",
        },
    },
    "secret-notes": {
        "private": True, "language": None, "description": "Private notes",
        "files": {"README.md": "# Secret notes\n\nNothing to see.\n"},
    },
}


def make_repos(root: Path) -> Path:
    """Create the bare remotes once; returns the git base directory."""
    base = root / "git" / OWNER
    for name, spec in REPOS.items():
        dest = base / f"{name}.git"
        if dest.exists():
            continue
        with tempfile.TemporaryDirectory(prefix="fg-src-") as src:
            for rel, text in spec["files"].items():
                path = Path(src) / rel
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(text, encoding="utf-8", newline="\n")
            init_repo(src, "Initial commit")
            dest.parent.mkdir(parents=True, exist_ok=True)
            subprocess.run(["git", "clone", "--bare", "-q", src, str(dest)], check=True, capture_output=True)
    return root / "git"


class _State:
    def __init__(self) -> None:
        self.pulls: list[dict] = []
        self.polls = 0
        self.lock = threading.Lock()


def _handler(state: _State, web_base: str):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args) -> None:  # keep test output quiet
            pass

        def _send(self, code: int, body) -> None:
            data = json.dumps(body).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def _authed(self) -> bool:
            if self.headers.get("Authorization") == f"Bearer {TOKEN}":
                return True
            self._send(401, {"message": "Bad credentials"})
            return False

        def _body(self) -> bytes:
            return self.rfile.read(int(self.headers.get("Content-Length") or 0))

        def do_GET(self) -> None:
            path = self.path.split("?", 1)[0]
            if path == "/user":
                if self._authed():
                    self._send(200, USER)
            elif path == "/user/repos":
                if self._authed():
                    page = int(parse_qs(self.path.partition("?")[2]).get("page", ["1"])[0])
                    self._send(200, [] if page > 1 else [
                        {"full_name": f"{OWNER}/{n}", "name": n, "description": s["description"],
                         "language": s["language"], "private": s["private"], "default_branch": "main",
                         "updated_at": "2026-11-27T10:00:00Z"} for n, s in REPOS.items()])
            else:
                self._send(404, {"message": "Not Found"})

        def do_POST(self) -> None:
            path = self.path.split("?", 1)[0]
            parts = path.strip("/").split("/")
            if path == "/login/device/code":
                self._body()
                self._send(200, {"device_code": "dev-1", "user_code": "ABCD-1234",
                                 "verification_uri": f"{web_base}/login/device", "expires_in": 900, "interval": 1})
            elif path == "/login/oauth/access_token":
                self._body()
                with state.lock:
                    state.polls += 1
                    first = state.polls == 1
                self._send(200, {"error": "authorization_pending"} if first else
                           {"access_token": TOKEN, "token_type": "bearer", "scope": "repo"})
            elif len(parts) == 4 and parts[0] == "repos" and parts[3] == "pulls":
                if self._authed():
                    body = json.loads(self._body() or b"{}")
                    with state.lock:
                        state.pulls.append({"repo": f"{parts[1]}/{parts[2]}", **body})
                        number = len(state.pulls)
                    self._send(201, {"number": number,
                                     "html_url": f"{web_base}/{parts[1]}/{parts[2]}/pull/{number}"})
            else:
                self._send(404, {"message": "Not Found"})

    return Handler


def start(port: int, root: Path) -> tuple[ThreadingHTTPServer, _State]:
    """Start in a daemon thread (port 0 picks a free one); returns (server, state)."""
    make_repos(root)
    state = _State()
    server = ThreadingHTTPServer(("127.0.0.1", port), _handler(state, ""))
    server.RequestHandlerClass = _handler(state, f"http://127.0.0.1:{server.server_address[1]}")
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, state


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8799)
    ap.add_argument("--root", type=Path, required=True)
    args = ap.parse_args()
    git_base = make_repos(args.root)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), _handler(_State(), f"http://127.0.0.1:{args.port}"))
    print(f"fake GitHub on http://127.0.0.1:{args.port} git base {git_base.as_posix()}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
