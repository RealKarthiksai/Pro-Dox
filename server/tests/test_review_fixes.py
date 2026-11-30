"""Regression tests for review findings: unmerged approvals, bad links, branch names, JUnit trust, symlinked docs."""
from __future__ import annotations

from pathlib import Path

import pytest

from prodox import ingest, scaffold
from prodox.errors import ProdoxError
from prodox.gitio import GitError, LocalGit, init_repo
from prodox.schema import serialize

from conftest import World, commit_change


def _guide(doc_id: str, **extra) -> str:
    fm = {"id": doc_id, "type": "guide", "title": f"Guide {doc_id}", "status": "approved", "owner": "t", "version": 1, **extra}
    return serialize(fm, "# Guide\n\nSome text.\n")


def test_sync_keeps_an_approved_proposal_until_its_branch_is_merged(world: World) -> None:
    done = world.client.post(world.url("/docs/REQ-105/transition"), headers=world.h("rita"), json={"to": "approved"}).json()
    assert world.client.get(world.url("/docs/REQ-105"), headers=world.h("victor")).json()["version"] == 2
    report = world.client.post(world.url("/sync"), headers=world.h("alice"), json={}).json()["result"]
    kept = world.client.get(world.url("/docs/REQ-105"), headers=world.h("victor")).json()
    assert report["pending_merge"] == ["REQ-105"] and kept["status"] == "approved" and kept["version"] == 2 and kept["source"] == "proposal"
    LocalGit(world.sample_repo)._run("merge", "-q", "--ff-only", done["branch"])
    report = world.client.post(world.url("/sync"), headers=world.h("alice"), json={}).json()["result"]
    merged = world.client.get(world.url("/docs/REQ-105"), headers=world.h("victor")).json()
    assert report["pending_merge"] == [] and merged["source"] == "git" and merged["status"] == "approved" and merged["version"] == 2


def test_bad_code_link_or_front_matter_does_not_abort_the_sync(world: World) -> None:
    commit_change(world.sample_repo, "docs/guides/GUIDE-A.md", _guide("GUIDE-A", links={"code": ["../../x"]}))
    commit_change(world.sample_repo, "docs/guides/GUIDE-B.md", "---\nid: GUIDE-B\ntype: guide\ntitle: B\nstatus: approved\nowner: t\nversion: 1\nlinks: nope\n---\nbody\n")
    commit_change(world.sample_repo, "docs/guides/GUIDE-C.md", _guide("GUIDE-C"))
    job = world.client.post(world.url("/sync"), headers=world.h("alice"), json={}).json()
    assert job["state"] == "done", job
    ids = {d["doc_id"] for d in world.client.get(world.url("/docs"), headers=world.h("victor")).json()}
    assert {"GUIDE-A", "GUIDE-C", "REQ-104"} <= ids and "GUIDE-B" not in ids
    assert [e["path"] for e in job["result"]["errors"]] == ["docs/guides/GUIDE-B.md"]
    assert ingest.code_hash(ingest.GitSource(LocalGit(world.sample_repo), "main"), "../../x#f") == "missing"


def test_invalid_branch_names_are_rejected_not_500(world: World) -> None:
    for body in ({"branch": "-x"}, {"branch": "a..b"}, {"branch": "--upload-pack=x"}):
        assert world.client.post(world.url("/sync"), headers=world.h("alice"), json=body).status_code == 422
        assert world.client.post(world.url("/import"), headers=world.h("alice"), json=body).status_code == 422
        assert world.client.post(world.url("/proposals"), headers=world.h("dave"), json={"path": "docs/guides/G.md", "content": _guide("GUIDE-9"), **body}).status_code == 422
        assert world.client.post(world.url("/docs/REQ-105/transition"), headers=world.h("rita"), json={"to": "approved", **body}).status_code == 422
    conn, ctx = world.conn("alice")
    try:
        for fn in (lambda: ingest.sync_project(conn, ctx, "-x"), lambda: ingest.sync_project(conn, ctx, "a..b")):
            with pytest.raises(ProdoxError) as err:
                fn()
            assert err.value.code == "INVALID_INPUT"
    finally:
        conn.close()


def test_only_reviewers_may_post_test_results_and_ids_match_on_word_boundaries(world: World) -> None:
    junit = '<testsuite><testcase name="test_req_104_ok"/></testsuite>'
    for who in ("dave", "victor", "agent"):
        assert world.client.post(world.url("/test-results"), headers=world.h(who), json={"junit": junit}).status_code == 403, who
    assert world.client.post(world.url("/test-results"), headers=world.h("rita"), json={"junit": junit}).status_code == 200
    rows = {r["requirement"]: r for r in world.client.get(world.url("/trace"), headers=world.h("victor")).json()}
    assert rows["REQ-104"]["last_result"] == "pass"
    conn, ctx = world.conn("alice")
    try:
        longer = scaffold.release_check(conn, ctx, '<testsuite><testcase name="test_req_1040_ok"/></testsuite>')
        assert longer["missing_passing_test"] == ["REQ-104"]  # REQ-1040 is not REQ-104
        mixed = scaffold.release_check(conn, ctx, '<testsuite><testcase name="test_req_104_a"/><testcase name="test_req_104_b"><failure/></testcase></testsuite>')
        assert mixed["missing_passing_test"] == ["REQ-104"]  # any failing case means fail
    finally:
        conn.close()


def test_commit_refuses_to_write_through_a_symlinked_docs_dir(tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    repo = tmp_path / "repo"
    repo.mkdir()
    (repo / "README.md").write_text("x\n", encoding="utf-8")
    init_repo(repo)
    git = LocalGit(repo)
    git._run("config", "core.symlinks", "true")
    blob = git._run("hash-object", "-w", "--stdin", stdin=str(outside).encode()).stdout.decode().strip()
    git._run("update-index", "--add", "--cacheinfo", f"120000,{blob},docs")
    git._run("-c", "user.name=T", "-c", "user.email=t@x.io", "commit", "--no-verify", "-m", "symlinked docs")
    with pytest.raises(GitError):
        git.commit_files("main", "prodox/evil", {"docs/guides/G.md": "pwned"}, "n", "n@x.io", "s", {"A": "b"})
    assert not list(outside.rglob("*"))
    assert len([ln for ln in git._text("worktree", "list").splitlines() if ln.strip()]) == 1
