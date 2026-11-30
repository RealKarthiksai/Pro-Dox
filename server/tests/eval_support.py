"""Shared fixtures for the eval gates (tests/eval_*.py). Run them explicitly: `uv run pytest tests/eval_*.py -q`."""
from __future__ import annotations

import importlib.util
import sys
from dataclasses import dataclass
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))

from eval_corpus import seed_corpus  # noqa: E402

from prodox import auth, db  # noqa: E402
from prodox.api import create_app  # noqa: E402

LOCAL = "http://127.0.0.1"  # the API only answers to local Host headers
from prodox.config import Settings  # noqa: E402

# tests/eval_golden.py and scripts/eval_golden.py share a module name, so the script is loaded under an alias.
_spec = importlib.util.spec_from_file_location("eval_golden_script", SCRIPTS / "eval_golden.py")
golden_script = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(golden_script)


def eval_settings(data_dir: Path) -> Settings:
    return Settings(data_dir=data_dir, inline_jobs=True, rate_rps=10_000, rate_burst=10_000, watch_seconds=0)


def open_conn(settings: Settings, token: str, pid: str) -> tuple[db.Conn, auth.Ctx]:
    conn = db.connect(settings)
    ctx = auth.resolve_ctx(conn, auth.authenticate(conn, token), pid)
    db.set_tenant(conn, ctx.org_id, ctx.project_id)
    return conn, ctx


@dataclass
class EvalEnv:
    settings: Settings
    client: TestClient
    token: str
    pid: str

    def conn(self) -> tuple[db.Conn, auth.Ctx]:
        return open_conn(self.settings, self.token, self.pid)


@pytest.fixture(scope="module")
def eval_env(tmp_path_factory: pytest.TempPathFactory) -> EvalEnv:
    """One 150-doc tenant (acme/eval, offset 0) shared by a test module."""
    settings = eval_settings(tmp_path_factory.mktemp("eval") / "data")
    token, pid = seed_corpus(settings, "acme", "owner@acme.example", "eval")
    return EvalEnv(settings, TestClient(create_app(settings), base_url=LOCAL), token, pid)
