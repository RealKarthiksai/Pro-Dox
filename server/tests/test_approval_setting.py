"""D-09: agent, importer and human writes are approved by default; `require_human_approval` restores review; stale edits merge."""
from __future__ import annotations

from prodox import db
from prodox.gitio import LocalGit
from prodox.schema import serialize

from conftest import World, commit_change, require_approval


def _guide(doc_id: str) -> str:
    return serialize({"id": doc_id, "type": "guide", "title": f"Guide {doc_id}", "status": "draft", "owner": "t", "version": 1},
                     "# Guide\n\nThe pangolin rollout procedure is described here.\n")


def test_only_org_admins_change_the_setting(world: World) -> None:
    detail = world.client.get(world.url(""), headers=world.h("alice")).json()
    assert detail["require_human_approval"] is False and detail["can"]["settings"] is True
    assert world.client.get(world.url(""), headers=world.h("agent")).json()["can"]["settings"] is False
    for who in ("rita", "dave", "agent"):
        r = world.client.patch(world.url("/settings"), headers=world.h(who), json={"require_human_approval": True})
        assert r.status_code == 403, who
    require_approval(world)
    off = world.client.patch(world.url("/settings"), headers=world.h("alice"), json={"require_human_approval": False})
    assert off.status_code == 200 and off.json()["require_human_approval"] is False


def test_agent_proposal_is_approved_by_default_and_agent_still_cannot_review(world: World) -> None:
    task = world.client.post(world.url("/tasks"), headers=world.h("dave"), json={"title": "Write docs"}).json()["id"]
    r = world.client.post(world.url("/proposals"), headers=world.h("agent"), json={
        "path": "docs/guides/GUIDE-900.md", "content": _guide("GUIDE-900"), "task_id": task, "rationale": "r", "model": "m"})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["state"] == "approved" and out["auto_approved"] is True and out["commit"]
    assert out["branch"] == f"prodox/{out['id']}" and out["branch"] in LocalGit(world.sample_repo).branches()
    doc = world.client.get(world.url("/docs/GUIDE-900"), headers=world.h("victor")).json()
    assert doc["status"] == "approved" and doc["trust"] == "agent"
    proposal = world.client.get(world.url(f"/proposals/{out['id']}"), headers=world.h("rita")).json()
    assert proposal["state"] == "approved" and proposal["decided_by"] == "policy:auto"
    conn, _ = world.conn("alice")
    try:
        actions = [r["action"] for r in db.rows(conn, "SELECT action FROM t_audit WHERE target = ?", (out["id"],))]
    finally:
        conn.close()
    assert "auto_approve" in actions and "approve" not in actions

    human = world.client.post(world.url("/proposals"), headers=world.h("dave"), json={
        "path": "docs/guides/GUIDE-902.md", "content": _guide("GUIDE-902"), "rationale": "r"})
    assert human.json()["state"] == "approved" and human.json()["auto_approved"] is True  # humans follow the same policy
    doc = world.client.get(world.url("/docs/GUIDE-902"), headers=world.h("victor")).json()
    assert doc["status"] == "approved" and doc["trust"] == "human"

    require_approval(world)
    pending = world.client.post(world.url("/proposals"), headers=world.h("dave"), json={
        "path": "docs/guides/GUIDE-901.md", "content": _guide("GUIDE-901").replace("pangolin", "narwhal"), "rationale": "r"})
    assert pending.json()["state"] == "pending"  # with the setting on, human proposals wait for a reviewer
    assert world.client.post(world.url(f"/proposals/{pending.json()['id']}/approve"), headers=world.h("agent"), json={}).status_code == 403
    assert world.client.post(world.url("/docs/REQ-105/transition"), headers=world.h("agent"), json={"to": "approved"}).status_code == 403


def test_import_is_approved_by_default(world: World) -> None:
    job = world.client.post(world.url("/import"), headers=world.h("alice"), json={}).json()
    assert job["state"] == "done", job
    doc = world.client.get(world.url("/docs/ARC-OVERVIEW"), headers=world.h("victor")).json()
    assert doc["status"] == "approved" and doc["trust"] == "generated" and doc["source"] == "generated"


def _edit_req_105(world: World, old: str, new: str) -> str:
    doc = world.client.get(world.url("/docs/REQ-105"), headers=world.h("dave")).json()
    r = world.client.post(world.url("/proposals"), headers=world.h("dave"), json={
        "path": doc["path"], "content": serialize(doc["fm"], doc["body"].replace(old, new)), "rationale": "edit"})
    assert r.status_code == 200 and r.json()["kind"] == "edit", r.text
    return r.json()["id"]


def _approve(world: World, pid: str):
    return world.client.post(world.url(f"/proposals/{pid}/approve"), headers=world.h("rita"), json={})


def test_stale_edit_is_merged_onto_the_newer_version(world: World) -> None:
    require_approval(world)
    late = _edit_req_105(world, "5 seconds", "10 seconds")
    first = _edit_req_105(world, "fail transiently.", "fail transiently and recover quickly.")
    assert _approve(world, first).status_code == 200
    assert _approve(world, late).status_code == 200
    doc = world.client.get(world.url("/docs/REQ-105"), headers=world.h("victor")).json()
    assert doc["version"] == 3 and "10 seconds" in doc["body"] and "recover quickly" in doc["body"]


def test_git_edit_without_version_bump_is_merged_not_overwritten(world: World) -> None:
    require_approval(world)
    late = _edit_req_105(world, "5 seconds", "10 seconds")
    path = world.sample_repo / "docs/requirements/REQ-105.md"
    commit_change(world.sample_repo, "docs/requirements/REQ-105.md",
                  path.read_text(encoding="utf-8").replace("fail transiently.", "fail transiently and recover quickly."))
    assert world.client.post(world.url("/sync"), headers=world.h("alice"), json={}).status_code == 200
    git = LocalGit(world.sample_repo)
    objects_before = git._text("count-objects")
    merged, conflicts = git.merge_text("a\nb\nc\nd\n", "a\nB\nc\nd\n", "a\nb\nc\nD\n")
    assert (merged, conflicts) == ("a\nB\nc\nD\n", 0) and git._text("count-objects") == objects_before  # nothing written to the repo
    assert _approve(world, late).status_code == 200
    doc = world.client.get(world.url("/docs/REQ-105"), headers=world.h("victor")).json()
    assert "10 seconds" in doc["body"] and "recover quickly" in doc["body"]


def test_auto_approved_agent_docs_do_not_fill_gaps(world: World) -> None:
    task = world.client.post(world.url("/tasks"), headers=world.h("dave"), json={"title": "Glossary"}).json()["id"]
    content = serialize({"id": "GL-900", "type": "glossary", "title": "Glossary", "status": "draft", "owner": "t", "version": 1},
                        "# Glossary\n\n## Terms\n\n- Invoice: a bill sent to a customer.\n")
    r = world.client.post(world.url("/proposals"), headers=world.h("agent"), json={
        "path": "docs/glossary/GL-900.md", "content": content, "task_id": task, "rationale": "r", "model": "m"})
    assert r.status_code == 200 and r.json()["state"] == "approved", r.text
    gaps = world.client.get(world.url("/gap-report"), headers=world.h("victor")).json()
    assert "glossary" in gaps["missing"]


def test_conflicting_stale_edit_is_refused(world: World) -> None:
    require_approval(world)
    late = _edit_req_105(world, "5 seconds", "10 seconds")
    first = _edit_req_105(world, "5 seconds", "2 seconds")
    assert _approve(world, first).status_code == 200
    r = _approve(world, late)
    assert r.status_code == 409 and "changed since this proposal" in r.text
    doc = world.client.get(world.url("/docs/REQ-105"), headers=world.h("victor")).json()
    assert doc["version"] == 2 and "2 seconds" in doc["body"]
    assert world.client.get(world.url(f"/proposals/{late}"), headers=world.h("rita")).json()["state"] == "pending"
