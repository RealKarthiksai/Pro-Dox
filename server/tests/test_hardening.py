"""Git write path safety, watcher, CLI and misc hardening (T0-05 style checks that fit a local MVP)."""
from __future__ import annotations

import json
import tempfile
from pathlib import Path

import pytest

from prodox import auth, db, ingest
from prodox.api import Watcher
from prodox.cli import main
from prodox.config import Settings
from prodox.gitio import GitError, LocalGit, safe_ref, safe_relpath
from prodox.jobs import JobRunner

from conftest import World, commit_change


def test_git_arguments_are_validated() -> None:
    for bad in ("--upload-pack=x", "-rf", "a..b", "", "main;rm"):
        with pytest.raises(GitError):
            safe_ref(bad)
    for bad in ("../x", "/abs", "C:/x", "a/../../b"):
        with pytest.raises(GitError):
            safe_relpath(bad)
    assert safe_ref("feature/x-1") == "feature/x-1" and safe_relpath("docs\\a.md") == "docs/a.md"


def test_failed_commit_still_removes_the_temporary_worktree(world: World) -> None:
    git = LocalGit(world.sample_repo)
    git._run("branch", "prodox/taken")
    before = {p.name for p in Path(tempfile.gettempdir()).glob("prodox-wt-*")}
    with pytest.raises(GitError):
        git.commit_files("main", "prodox/taken", {"docs/guides/G.md": "x"}, "n", "n@x.io", "s", {"A": "b"})
    assert {p.name for p in Path(tempfile.gettempdir()).glob("prodox-wt-*")} == before
    assert len([ln for ln in git._text("worktree", "list").splitlines() if ln.strip()]) == 1


def test_sync_reads_committed_content_unless_worktree_flag_is_set(world: World) -> None:
    path = world.sample_repo / "docs/requirements/REQ-105.md"
    path.write_text(path.read_text(encoding="utf-8").replace("3 times", "4 times"), encoding="utf-8", newline="\n")  # uncommitted edit
    ingest_job = lambda body: world.client.post(world.url("/sync"), headers=world.h("alice"), json=body).json()["result"]
    assert ingest_job({})["updated"] == 0
    assert ingest_job({"worktree": True})["updated"] == 1
    assert "4 times" in world.client.get(world.url("/docs/REQ-105"), headers=world.h("victor")).json()["body"]
    fs = ingest.FsSource(world.sample_repo)
    assert fs.read("../outside.txt") is None and fs.read("docs/requirements/REQ-105.md") is not None


def test_watcher_syncs_when_a_branch_head_moves(world: World) -> None:
    watcher = Watcher(world.settings, JobRunner(world.settings))
    watcher.poll()  # heads are already synced: nothing changes
    commit_change(world.sample_repo, "docs/guides/GUIDE-900.md",
                  "---\nid: GUIDE-900\ntype: guide\ntitle: Watcher guide\nstatus: approved\nowner: t\nversion: 1\n---\n# Watcher guide\n\nThe pangolin story.\n")
    watcher.poll()
    assert world.client.get(world.url("/search"), headers=world.h("victor"), params={"q": "pangolin"}).json()["results"][0]["doc_id"] == "GUIDE-900"


def test_request_id_header_and_cors(world: World) -> None:
    r = world.client.get("/api/health", headers={"Origin": "http://localhost:3000", "X-Request-Id": "abc123"})
    assert r.headers["x-request-id"] == "abc123" and r.headers["access-control-allow-origin"] == "http://localhost:3000"
    assert "access-control-allow-origin" not in world.client.get("/api/health", headers={"Origin": "http://evil.example"}).headers


def test_job_failures_are_recorded_not_lost(world: World) -> None:
    conn = db.connect(world.settings)
    conn.execute("UPDATE projects SET repo_path = '/does/not/exist' WHERE id = ?", (world.sample,))
    conn.close()
    job = world.client.post(world.url("/sync"), headers=world.h("alice"), json={}).json()
    assert job["state"] == "failed" and "NOT_FOUND" in job["error"]
    assert world.client.get(world.url(f"/jobs/{job['id']}"), headers=world.h("alice")).json()["state"] == "failed"


def test_members_and_agent_tokens_need_an_admin(world: World) -> None:
    body = {"email": "x@acme.test", "role": "viewer"}
    assert world.client.post(world.url("/members"), headers=world.h("rita"), json=body).status_code == 403
    assert world.client.post(world.url("/agent-tokens"), headers=world.h("rita"), json={"label": "x", "scopes": ["read"]}).status_code == 403
    bad_scope = world.client.post(world.url("/agent-tokens"), headers=world.h("alice"), json={"label": "x", "scopes": ["approve"]})
    assert bad_scope.status_code == 422
    assert world.client.post(world.url("/sync"), headers=world.h("rita"), json={}).status_code == 403
    assert world.client.post(world.url("/import"), headers=world.h("dave"), json={}).status_code == 403


def test_project_creation_is_admin_only(world: World) -> None:
    body = {"name": "third", "profile": "enterprise"}
    assert world.client.post("/api/orgs/acme/projects", headers=world.h("rita"), json=body).status_code == 403
    assert world.client.post("/api/orgs/zeta/projects", headers=world.h("alice"), json=body).status_code == 403
    r = world.client.post("/api/orgs/acme/projects", headers=world.h("alice"), json=body)
    assert r.status_code == 200 and r.json()["profile"] == "enterprise"
    assert world.client.post("/api/orgs/acme/projects", headers=world.h("alice"), json=body).status_code == 409
    me = world.client.get("/api/me", headers=world.h("victor")).json()
    assert [p["name"] for p in me["projects"]] == ["sample"] and me["projects"][0]["role"] == "viewer"


def test_tokens_are_stored_hashed(world: World) -> None:
    conn = db.connect(world.settings)
    try:
        stored = {r["token_hash"] for r in conn.execute("SELECT token_hash FROM tokens")}
        assert world.tokens["alice"] not in stored and all(len(h) == 64 for h in stored)
    finally:
        conn.close()


def test_mcp_config_prints_a_working_agent_config(world: World, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.setenv("PRODOX_DATA_DIR", str(world.settings.data_dir))
    with pytest.raises(SystemExit) as exit_info:
        main(["mcp-config", "--project", world.sample, "--client", "cursor"])
    out = capsys.readouterr().out
    assert exit_info.value.code == 0
    server = json.loads(out.split("\n", 1)[1])["mcpServers"]["prodox"]  # first line is a comment saying where to save it
    assert server["args"][-3:] == ["run", "prodox", "mcp"]
    assert server["env"]["PRODOX_PROJECT"] == world.sample and server["env"]["PRODOX_DATA_DIR"] == str(world.settings.data_dir)
    conn = db.connect(Settings.from_env())  # the CLI mints tokens on the real clock, not the test clock
    try:
        tok = auth.authenticate(conn, server["env"]["PRODOX_TOKEN"])
    finally:
        conn.close()
    assert tok.actor_type == "agent" and tok.project_id == world.sample and set(tok.scopes) == {"read", "propose", "claim"}

    with pytest.raises(SystemExit) as exit_info:
        main(["mcp-config", "--project", "sample", "--client", "claude", "--token", server["env"]["PRODOX_TOKEN"]])
    assert exit_info.value.code == 0 and "claude mcp add-json prodox '" in capsys.readouterr().out


def test_cli_end_to_end(world: World, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.setenv("PRODOX_DATA_DIR", str(tmp_path / "cli-data"))

    def call(*argv: str) -> tuple[int, str]:
        capsys.readouterr()
        with pytest.raises(SystemExit) as exit_info:
            main(list(argv))
        return exit_info.value.code, capsys.readouterr().out

    code, out = call("bootstrap", "--org", "beta", "--owner-email", "owner@beta.test")
    assert code == 0 and json.loads(out)["token"].startswith("pdx_")
    code, out = call("token", "create", "--org", "beta", "--email", "owner@beta.test")
    assert code == 0 and json.loads(out)["token"].startswith("pdx_")
    assert call("token", "create", "--org", "beta", "--email", "nobody@beta.test")[0] == 1

    bad = tmp_path / "bad.md"
    bad.write_text("---\nid: REQ-1\ntype: requirement\ntitle: T\nstatus: draft\nowner: o\nversion: 1\npriority: must\nverification: test\nacceptance: []\n---\n## Requirement\n\nIt is fast.\n", encoding="utf-8")
    code, out = call("lint", str(bad))
    assert code == 1 and "vague_word" in out and "missing_acceptance" in out
    assert call("lint", str(Path(__file__).resolve().parents[2] / "docs"))[0] == 0

    monkeypatch.setenv("PRODOX_DATA_DIR", str(world.settings.data_dir))
    monkeypatch.setenv("PRODOX_TOKEN", world.tokens["alice"])
    code, out = call("sync", "--project", world.sample)
    assert code == 0 and json.loads(out)["commit"]
    zip_path = tmp_path / "export.zip"
    assert call("export", "--project", world.sample, "--out", str(zip_path))[0] == 0 and zip_path.stat().st_size > 0
    code, out = call("audit-export", "--project", world.sample)
    assert code == 0 and any(json.loads(line)["action"] == "sync" for line in out.splitlines())
    backup = tmp_path / "backup.db"
    assert call("backup", str(backup))[0] == 0 and backup.exists()
    assert call("restore", str(backup))[0] == 0
    monkeypatch.setenv("PRODOX_TOKEN", world.tokens["victor"])
    assert call("sync", "--project", world.sample)[0] == 1  # a viewer may not sync
    git = LocalGit(world.sample_repo)
    base = git.rev_parse("main")
    charge = (world.sample_repo / "src/billing/charge.py").read_text(encoding="utf-8")
    commit_change(world.sample_repo, "src/billing/charge.py", charge.replace("positive", "above zero"))
    code, out = call("drift", "--repo", str(world.sample_repo), "--base", base or "", "--head", "main")
    assert code == 1 and "REQ-104" in out


def test_settings_from_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("PRODOX_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("PRODOX_DOC_BUDGET", "9")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "")
    s = Settings.from_env()
    assert s.data_dir == tmp_path and s.doc_budget == 9 and s.anthropic_key is None and s.lease_seconds == 900
