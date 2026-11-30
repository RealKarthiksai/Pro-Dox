from __future__ import annotations

import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from prodox import auth, db
from prodox.api import create_app
from prodox.config import Settings
from prodox.demo import SAMPLE_REPO, _other_repo, copy_repo, seed_demo
from prodox.gitio import LocalGit, init_repo

START = 1_800_000_000.0
# The API only answers to local Host headers (DNS-rebinding guard), so test clients talk to 127.0.0.1.
LOCAL = "http://127.0.0.1"


class Clock:
    def __init__(self) -> None:
        self.now = START

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


@pytest.fixture(scope="session")
def repo_templates(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Path]:
    base = tmp_path_factory.mktemp("templates")
    sample = copy_repo(SAMPLE_REPO, base / "sample")
    init_repo(sample)
    other = _other_repo(base / "other")
    init_repo(other)
    return {"sample": sample, "other": other}


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def settings(tmp_path: Path, clock: Clock) -> Settings:
    return Settings(data_dir=tmp_path / "data", inline_jobs=True, clock=clock, rate_rps=10_000, rate_burst=10_000, watch_seconds=0)


@dataclass
class World:
    settings: Settings
    client: TestClient
    projects: dict[str, str]
    tokens: dict[str, str]
    agent_token: str
    clock: Clock
    extra: dict[str, Any] = field(default_factory=dict)

    def h(self, who: str) -> dict[str, str]:
        token = self.agent_token if who == "agent" else self.tokens[who]
        return {"Authorization": f"Bearer {token}"}

    @property
    def sample(self) -> str:
        return self.projects["sample"]

    @property
    def other(self) -> str:
        return self.projects["other"]

    @property
    def sample_repo(self) -> Path:
        return self.settings.repos_dir / "sample"

    def conn(self, who: str = "alice", project: str | None = "sample") -> tuple[db.Conn, auth.Ctx]:
        conn = db.connect(self.settings)
        ctx = auth.resolve_ctx(conn, auth.authenticate(conn, self.agent_token if who == "agent" else self.tokens[who]),
                               self.projects[project or "sample"])
        db.set_tenant(conn, ctx.org_id, ctx.project_id)
        return conn, ctx

    def url(self, path: str, project: str = "sample") -> str:
        return f"/api/projects/{self.projects[project]}{path}"


@pytest.fixture
def world(settings: Settings, repo_templates: dict[str, Path], clock: Clock) -> World:
    for name, template in repo_templates.items():
        shutil.copytree(template, settings.repos_dir / name)
    seeded = seed_demo(settings)
    return World(settings, TestClient(create_app(settings), base_url=LOCAL), seeded["projects"], seeded["tokens"], seeded["agent_token"], clock)


def require_approval(world: World, project: str = "sample") -> None:
    """Turn on `require_human_approval` (pre-D-09 flow: agent and importer writes wait for a human)."""
    r = world.client.patch(world.url("/settings", project), json={"require_human_approval": True}, headers=world.h("alice"))
    assert r.status_code == 200 and r.json()["require_human_approval"] is True, r.text


def commit_change(repo: Path, rel: str, content: str, message: str = "change") -> str:
    path = repo / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8", newline="\n")
    git = LocalGit(repo)
    git._run("add", "-A")
    git._run("-c", "user.name=Dev", "-c", "user.email=dev@example.com", "commit", "--no-verify", "-m", message)
    return git.rev_parse("main") or ""
