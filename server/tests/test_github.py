"""T8-01: Sign in with GitHub -> repo cards -> open (bare clone + index) -> edit plain README -> publish (PR)."""
from __future__ import annotations

import dataclasses
import logging
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from prodox import github
from prodox.api import create_app
from prodox.config import Settings

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import fake_github  # noqa: E402

LOCAL = "http://127.0.0.1"


@pytest.fixture
def gh(settings: Settings, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    server, state = fake_github.start(0, tmp_path / "fg")
    base = f"http://127.0.0.1:{server.server_address[1]}"
    s = dataclasses.replace(settings, github_api=base, github_web=base, github_git_base=(tmp_path / "fg" / "git").as_posix(),
                            github_use_gh=True, github_client_id=None)
    monkeypatch.setattr(github, "token_from_gh", lambda _s: None)
    yield s, TestClient(create_app(s), base_url=LOCAL), state, tmp_path / "fg"
    server.shutdown()


def _signin(client: TestClient) -> dict[str, str]:
    assert client.post("/api/github/login", json={"method": "auto"}).json()["need_pat"] is True
    res = client.post("/api/github/login", json={"method": "pat", "token": fake_github.TOKEN})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['token']}"}


def test_t8_01_github_repo_flow(gh, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    s, client, state, fg_root = gh
    h = _signin(client)

    assert client.get("/api/auth/accounts").json() == []  # GitHub accounts never appear on the passwordless picker
    assert client.get("/api/me", headers=h).json()["name"] == "Octo Cat"
    cards = client.get("/api/github/repos", headers=h).json()
    assert {c["full_name"]: c["private"] for c in cards} == {"octo/hello-docs": False, "octo/secret-notes": True}

    opened = client.post("/api/github/repos/octo/hello-docs/open", headers=h).json()
    pid = opened["project_id"]
    assert client.get(f"/api/projects/{pid}/jobs/{opened['job_id']}", headers=h).json()["state"] == "done"
    assert client.post("/api/github/repos/Octo/Hello-Docs/open", headers=h).json() == {"project_id": pid, "job_id": None}
    repo_dir = s.repos_dir / "github" / "octo" / "hello-docs.git"

    docs = {d["doc_id"]: d for d in client.get(f"/api/projects/{pid}/docs", headers=h).json() if d["source"] != "generated"}
    assert {"GUIDE-README", "GUIDE-docs.guide"} <= set(docs)
    assert docs["GUIDE-README"]["title"] == "Hello docs"
    hits = client.get(f"/api/projects/{pid}/search", params={"q": "zebra toolkit"}, headers=h).json()
    assert "GUIDE-docs.guide" in str(hits)
    hits = client.get(f"/api/projects/{pid}/search", params={"q": "README.md"}, headers=h).json()["results"]
    assert hits and hits[0]["doc_id"] == "GUIDE-README"
    card = next(c for c in client.get("/api/github/repos", headers=h).json() if c["name"] == "hello-docs")
    assert card["project_id"] == pid and card["docs_count"] == 2

    new_text = "# Hello docs\n\nWelcome. Run `make start` to begin, then open the dashboard.\n"
    saved = client.post(f"/api/projects/{pid}/proposals", headers=h,
                        json={"path": "README.md", "content": new_text.rstrip("\n"),"doc_id": "GUIDE-README"}).json()
    assert saved["state"] == "approved", saved
    assert client.get(f"/api/projects/{pid}/publish-state", params={"doc_id": "GUIDE-README"}, headers=h).json()["unpublished"]
    committed = subprocess.run(["git", "-C", str(repo_dir), "show", f"{saved['branch']}:README.md"],
                               capture_output=True, check=True).stdout.decode()
    assert committed == new_text  # no front matter added; the file's final newline survives the editor

    pub = client.post(f"/api/projects/{pid}/publish", headers=h, json={"doc_id": "GUIDE-README"})
    assert pub.status_code == 200, pub.text
    assert pub.json()["url"].endswith("/octo/hello-docs/pull/1")
    remote = fg_root / "git" / "octo" / "hello-docs.git"
    pushed = subprocess.run(["git", "-C", str(remote), "show", f"{saved['branch']}:README.md"], capture_output=True, check=True)
    assert pushed.stdout.decode() == new_text
    assert not client.get(f"/api/projects/{pid}/publish-state", params={"doc_id": "GUIDE-README"}, headers=h).json()["unpublished"]
    assert state.pulls[0]["head"] == saved["branch"] and state.pulls[0]["base"] == "main"

    # Format change: plain -> requirement-free typed doc (guide header block) and back.
    typed = client.post(f"/api/projects/{pid}/docs/GUIDE-docs.guide/format", headers=h, json={"format": "runbook"}).json()
    assert typed["state"] == "approved" and typed["doc_id"] == "RB-docs.guide", typed
    ids = {d["doc_id"] for d in client.get(f"/api/projects/{pid}/docs", headers=h).json()}
    assert "RB-docs.guide" in ids and "GUIDE-docs.guide" not in ids

    token_file = s.data_dir / "secrets" / next(p.name for p in (s.data_dir / "secrets").iterdir())
    assert not token_file.resolve().is_relative_to(s.repos_dir.resolve())
    assert fake_github.TOKEN not in caplog.text
    for path in ("/api/me", "/api/github/repos", f"/api/projects/{pid}", f"/api/projects/{pid}/docs"):
        assert fake_github.TOKEN not in client.get(path, headers=h).text
    assert fake_github.TOKEN not in (repo_dir / "config").read_text()


def test_t8_01_gh_cli_and_device_flow(gh, monkeypatch: pytest.MonkeyPatch) -> None:
    s, client, _, _ = gh
    monkeypatch.setattr(github, "token_from_gh", lambda _s: fake_github.TOKEN)
    assert "token" in client.post("/api/github/login", json={"method": "auto"}).json()

    device = TestClient(create_app(dataclasses.replace(s, github_client_id="Iv1.test")), base_url=LOCAL)
    start = device.post("/api/github/login", json={"method": "auto"}).json()
    assert start["user_code"] == "ABCD-1234"
    assert device.post("/api/github/login/poll", json={"device_id": start["device_id"]}).json()["pending"] is True
    assert "token" in device.post("/api/github/login/poll", json={"device_id": start["device_id"]}).json()
    assert device.post("/api/github/login/poll", json={"device_id": start["device_id"]}).status_code == 409


def test_formats_listed_from_registry(gh) -> None:
    from prodox.schema import DOC_TYPES
    _, client, _, _ = gh
    keys = [c["key"] for c in client.get("/api/formats").json()]
    assert keys[:2] == ["plain", "prodox"] and set(keys[2:]) <= set(DOC_TYPES)
    assert {"requirement", "adr", "runbook"} <= set(keys) and "threat" not in keys
