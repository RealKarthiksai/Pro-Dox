"""Regression tests for the second review round: report accuracy, CORS, drift baselines, branch cleanup, citations,
messages, rate-limit keys, snippets, the watcher and the repository allow-list."""
from __future__ import annotations

import dataclasses
import shutil
import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from prodox import search
from prodox.api import JobRunner, Watcher, create_app
from prodox.config import Settings
from prodox.demo import ORG
from prodox.gitio import GitError, LocalGit, init_repo

from conftest import LOCAL, World, commit_change
from test_review_fixes import _guide


def _fresh_project(world: World, repo_templates: dict[str, Path], name: str) -> str:
    shutil.copytree(repo_templates["sample"], world.settings.repos_dir / name)
    r = world.client.post(f"/api/orgs/{ORG}/projects", headers=world.h("alice"),
                          json={"name": name, "repo_path": str(world.settings.repos_dir / name)})
    assert r.status_code == 200, r.text
    return r.json()["id"]


def test_import_gap_report_counts_docs_already_in_the_repository(world: World, repo_templates: dict[str, Path]) -> None:
    pid = _fresh_project(world, repo_templates, "fresh")  # registered but never synced
    job = world.client.post(f"/api/projects/{pid}/import", headers=world.h("alice"), json={}).json()
    assert job["state"] == "done", job
    report = job["result"]["gap_report"]
    again = world.client.get(f"/api/projects/{pid}/gap-report", headers=world.h("alice")).json()
    assert report == again
    assert any(i["present"] and i["satisfied_by"] == "document" for i in report["items"])


def test_cors_origins_default_to_dev_ports_and_are_configurable(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    def preflight(settings: Settings, origin: str) -> str | None:
        client = TestClient(create_app(settings), base_url=LOCAL)
        r = client.options("/api/health", headers={"Origin": origin, "Access-Control-Request-Method": "GET"})
        return r.headers.get("access-control-allow-origin")

    monkeypatch.delenv("PRODOX_CORS_ORIGINS", raising=False)
    default = Settings.from_env()
    assert preflight(default, "http://localhost:3007") == "http://localhost:3007"
    assert preflight(default, "http://127.0.0.1:3000") == "http://127.0.0.1:3000"
    assert preflight(default, "http://localhost:4000") is None
    monkeypatch.setenv("PRODOX_CORS_ORIGINS", "https://docs.example.com, https://b.example.com")
    custom = Settings.from_env()
    assert preflight(custom, "https://docs.example.com") == "https://docs.example.com"
    assert preflight(custom, "http://localhost:3000") is None


def test_closing_a_drift_task_does_not_reopen_it_on_the_next_sync(world: World) -> None:
    charge = (world.sample_repo / "src/billing/charge.py").read_text(encoding="utf-8")
    commit_change(world.sample_repo, "src/billing/charge.py", charge.replace("return True\n\n\ndef refund", "return invoice.amount_cents > 0\n\n\ndef refund"))
    world.client.post(world.url("/sync"), headers=world.h("alice"), json={})

    def drift_tasks() -> list[dict]:
        return [t for t in world.client.get(world.url("/tasks"), headers=world.h("victor")).json() if t["kind"] == "drift"]

    (task,) = drift_tasks()
    claim = world.client.post(world.url(f"/tasks/{task['id']}/claim"), headers=world.h("agent"), json={}).json()
    done = world.client.post(world.url(f"/tasks/{task['id']}/release"), headers=world.h("agent"),
                             json={"lease_id": claim["lease_id"], "done": True})
    assert done.status_code == 200, done.text
    world.client.post(world.url("/sync"), headers=world.h("alice"), json={})
    assert [t["state"] for t in drift_tasks()] == ["done"]
    assert world.client.get(world.url("/docs/REQ-104"), headers=world.h("victor")).json()["stale"] is False


def test_failed_commit_leaves_no_branch_behind_so_a_retry_works(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    (repo / "docs").mkdir(parents=True)
    (repo / "docs" / "a.md").write_text("x\n", encoding="utf-8")
    init_repo(repo)
    git = LocalGit(repo)
    with pytest.raises(GitError):  # an empty author name makes `git commit` fail after the branch was created
        git.commit_files("main", "prodox/p1", {"docs/b.md": "y\n"}, "", "a@b.test", "subject", {})
    assert "prodox/p1" not in git.branches()
    git.commit_files("main", "prodox/p1", {"docs/b.md": "y\n"}, "Dev", "a@b.test", "subject", {})
    assert "prodox/p1" in git.branches()


def test_existing_branch_is_not_deleted_when_the_new_branch_name_collides(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    (repo / "docs").mkdir(parents=True)
    (repo / "docs" / "a.md").write_text("x\n", encoding="utf-8")
    init_repo(repo)
    git = LocalGit(repo)
    git.commit_files("main", "prodox/p2", {"docs/b.md": "y\n"}, "Dev", "a@b.test", "first", {})
    with pytest.raises(GitError):
        git.commit_files("main", "prodox/p2", {"docs/c.md": "z\n"}, "Dev", "a@b.test", "second", {})
    assert "prodox/p2" in git.branches() and git.show("prodox/p2", "docs/b.md") == "y\n"


def test_answer_citations_carry_updated_at(world: World) -> None:
    r = world.client.post(world.url("/ask"), headers=world.h("victor"), json={"question": "What should I do when a payment is stuck pending?"})
    citations = r.json()["citations"]
    assert citations and all(c["updated_at"] for c in citations)


def test_permission_refusals_are_grammatical(world: World) -> None:
    r = world.client.post(world.url("/sync"), headers=world.h("victor"), json={})
    assert r.status_code == 403 and r.json()["error"]["message"] == "human may not sync the repository"
    r = world.client.post(world.url("/proposals"), headers=world.h("victor"),
                          json={"path": "docs/guides/G.md", "content": _guide("GUIDE-G")})
    assert r.status_code == 403 and r.json()["error"]["message"] == "human may not propose changes"


def test_rate_limit_is_per_principal_not_per_header_spelling(world: World) -> None:
    app = create_app(dataclasses.replace(world.settings, rate_rps=0.0001, rate_burst=3))
    client = TestClient(app, base_url=LOCAL)
    token = world.tokens["victor"]
    spellings = [f"Bearer {token}", f"bearer  {token}", f"BEARER {token} ", f"Bearer {token}"]
    codes = [client.get(world.url(""), headers={"Authorization": s}).status_code for s in spellings]
    assert codes[:3] == [200, 200, 200] and codes[3] == 429
    junk = [client.get(world.url(""), headers={"Authorization": f"Bearer junk-{i}"}).status_code for i in range(5)]
    assert junk[:3] == [401, 401, 401] and junk[3:] == [429, 429]  # junk tokens share the client-IP bucket


def test_search_snippet_skips_list_markers_and_headings(world: World) -> None:
    hits = world.client.get(world.url("/search"), headers=world.h("victor"),
                            params={"q": "look up the invoice idempotency key provider dashboard"}).json()["results"]
    rb = next(h for h in hits if h["doc_id"] == "RB-001")
    assert rb["snippet"].strip(". ") not in ("1", "2", "3", "") and len(rb["snippet"]) > 10
    assert search._snippet("## Steps\n\n1. Look up the invoice.\n2. Check the key.", {"invoice"}) == "Look up the invoice."
    assert search._snippet("## Only a heading", {"zzz"}) == "Only a heading"


def test_watcher_indexes_a_new_commit_within_the_poll_window(world: World) -> None:
    settings = dataclasses.replace(world.settings, watch_seconds=0.2)
    watcher = Watcher(settings, JobRunner(settings))
    commit_change(world.sample_repo, "docs/guides/GUIDE-WATCH.md", _guide("GUIDE-WATCH", title="Quokka rotation guide"))
    watcher.start()
    try:
        deadline = time.monotonic() + 15
        found = False
        while time.monotonic() < deadline and not found:
            hits = world.client.get(world.url("/search"), headers=world.h("victor"), params={"q": "GUIDE-WATCH"}).json()["results"]
            found = any(h["doc_id"] == "GUIDE-WATCH" for h in hits)
            time.sleep(0.1)
        assert found, "the watcher did not index the new commit within its poll window"
    finally:
        watcher.stop_event.set()
        watcher.join(timeout=5)
    assert not any(t.name == "prodox-watcher" and t.is_alive() for t in threading.enumerate())


def test_repo_path_must_be_under_an_allowed_root(world: World, tmp_path: Path) -> None:
    outside = tmp_path / "elsewhere"
    outside.mkdir()
    url = f"/api/orgs/{ORG}/projects"
    r = world.client.post(url, headers=world.h("alice"), json={"name": "evil", "repo_path": str(outside)})
    assert r.status_code == 422 and r.json()["error"]["code"] == "INVALID_INPUT"
    sneaky = world.settings.repos_dir / ".." / ".." / "elsewhere"
    assert world.client.post(url, headers=world.h("alice"), json={"name": "evil", "repo_path": str(sneaky)}).status_code == 422
    inside = world.settings.repos_dir / "okay"
    assert world.client.post(url, headers=world.h("alice"), json={"name": "okay", "repo_path": str(inside)}).status_code == 200
    extra = TestClient(create_app(dataclasses.replace(world.settings, extra_repo_roots=(tmp_path,))), base_url=LOCAL)
    assert extra.post(url, headers=world.h("alice"), json={"name": "extra", "repo_path": str(outside)}).status_code == 200
