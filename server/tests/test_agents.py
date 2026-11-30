"""Proposals, approval, leases, decisions, drift and duplicates (T1-05, T4-04, T6-01..T6-07)."""
from __future__ import annotations

import random
import threading

import pytest

from prodox import agents, auth, db, ingest
from prodox.errors import ProdoxError
from prodox.gitio import LocalGit
from prodox.schema import serialize

from conftest import World, commit_change, require_approval


def guide(doc_id: str, title: str, body: str, **fm_extra) -> str:
    fm = {"id": doc_id, "type": "guide", "title": title, "status": "draft", "owner": "team", "version": 1, **fm_extra}
    return serialize(fm, body)


def adr(doc_id: str, title: str, decision: str, topics: list[str], **links) -> str:
    fm = {"id": doc_id, "type": "adr", "title": title, "status": "draft", "owner": "team", "version": 1, "topics": topics, "decision": decision}
    if links:
        fm["links"] = links
    return serialize(fm, f"# {title}\n\n## Decision\n\n{decision}\n")


def new_task(world: World, title: str = "Work") -> str:
    return world.client.post(world.url("/tasks"), headers=world.h("dave"), json={"title": title}).json()["id"]


def propose_http(world: World, who: str, doc_id: str, task_id: str | None, body: str = "Some text about the quokka.", **kw):
    payload = {"path": f"docs/guides/{doc_id}.md", "content": guide(doc_id, f"Guide {doc_id}", f"# Guide\n\n{body}\n"),
               "task_id": task_id, "rationale": "why", "model": "claude-test", **kw}
    return world.client.post(world.url("/proposals"), headers=world.h(who), json=payload)


def test_T1_05_propose_review_approve_merge_sync(world: World) -> None:
    require_approval(world)
    git = LocalGit(world.sample_repo)
    head_before = git.rev_parse("main")
    task = new_task(world)
    r = propose_http(world, "agent", "GUIDE-100", task, "The aardvark protocol is documented here.")
    assert r.status_code == 200 and r.json()["state"] == "pending"
    pid = r.json()["id"]
    queue = world.client.get(world.url("/review-queue"), headers=world.h("rita")).json()
    assert any(i["kind"] == "proposal" and i["id"] == pid and i["trust"] == "agent_proposed" for i in queue)
    assert world.client.get(world.url("/search"), headers=world.h("rita"), params={"q": "aardvark"}).json()["results"] == []  # not in the index yet

    for who in ("victor", "dave", "agent"):
        assert world.client.post(world.url(f"/proposals/{pid}/approve"), headers=world.h(who), json={}).status_code == 403, who
    done = world.client.post(world.url(f"/proposals/{pid}/approve"), headers=world.h("rita"), json={})
    assert done.status_code == 200, done.text
    branch = done.json()["branch"]
    assert branch == f"prodox/{pid}" and branch in git.branches()
    assert git.rev_parse("main") == head_before  # the user's branch and working tree are untouched
    assert git._text("status", "--porcelain").strip() == ""
    assert len([ln for ln in git._text("worktree", "list").splitlines() if ln.strip()]) == 1  # temporary worktree removed
    message = git._text("log", "-1", "--format=%B", branch)
    assert "Prodox-Actor: agent:" in message and "Prodox-Model: claude-test" in message and f"Prodox-Task: {task}" in message
    assert git._text("log", "-1", "--format=%an", branch).strip() == "rita"

    doc = world.client.get(world.url("/docs/GUIDE-100"), headers=world.h("victor")).json()
    assert doc["status"] == "approved" and doc["pr_ref"] == branch and doc["source"] == "proposal"
    assert doc["history"][0]["actor_type"] == "agent" and doc["history"][0]["model"] == "claude-test"
    assert world.client.get(world.url("/search"), headers=world.h("victor"), params={"q": "aardvark"}).json()["results"][0]["doc_id"] == "GUIDE-100"

    git._run("merge", "-q", "--ff-only", branch)
    sync = world.client.post(world.url("/sync"), headers=world.h("alice"), json={}).json()["result"]
    merged = world.client.get(world.url("/docs/GUIDE-100"), headers=world.h("victor")).json()
    assert merged["source"] == "git" and merged["status"] == "approved" and merged["pr_ref"] is None and sync["tombstoned"] == 0
    assert world.client.post(world.url(f"/proposals/{pid}/approve"), headers=world.h("rita"), json={}).status_code == 409


def test_reject_and_human_edit_flow(world: World) -> None:
    require_approval(world)
    r = propose_http(world, "dave", "GUIDE-101", None)
    pid = r.json()["id"]
    assert world.client.post(world.url(f"/proposals/{pid}/reject"), headers=world.h("rita"), json={"reason": "no"}).json()["state"] == "rejected"
    assert world.client.get(world.url("/docs/GUIDE-101"), headers=world.h("victor")).status_code == 404
    doc = world.client.get(world.url("/docs/REQ-105"), headers=world.h("victor")).json()
    edit = world.client.post(world.url("/proposals"), headers=world.h("dave"), json={
        "path": doc["path"], "content": serialize(doc["fm"], doc["body"].replace("5 seconds", "10 seconds")), "rationale": "typo"})
    assert edit.json()["kind"] == "edit"
    approved = world.client.post(world.url(f"/proposals/{edit.json()['id']}/approve"), headers=world.h("rita"), json={})
    assert approved.status_code == 200
    after = world.client.get(world.url("/docs/REQ-105"), headers=world.h("victor")).json()
    assert after["version"] == 2 and "10 seconds" in after["body"] and after["status"] == "approved"


def test_T4_04_agent_can_never_approve_or_transition(world: World) -> None:
    require_approval(world)
    task = new_task(world)
    pid = propose_http(world, "agent", "GUIDE-110", task).json()["id"]
    assert world.client.post(world.url(f"/proposals/{pid}/approve"), headers=world.h("agent"), json={}).status_code == 403
    assert world.client.post(world.url(f"/proposals/{pid}/reject"), headers=world.h("agent"), json={}).status_code == 403
    assert world.client.post(world.url("/docs/REQ-105/transition"), headers=world.h("agent"), json={"to": "approved"}).status_code == 403
    assert world.client.post(world.url("/docs/REQ-105/transition"), headers=world.h("dave"), json={"to": "approved"}).status_code == 403
    conn, ctx = world.conn("agent")
    try:
        assert not auth.can(ctx, "approve") and not auth.can(ctx, "transition") and not auth.can(ctx, "manage_members")
        with pytest.raises(ProdoxError) as err:
            agents.approve(conn, ctx, pid)
        assert err.value.code == "FORBIDDEN"
    finally:
        conn.close()
    r = world.client.get(world.url("/docs/GUIDE-110"), headers=world.h("victor"))
    assert r.status_code == 404  # still only a proposal


def test_lifecycle_transitions(world: World) -> None:
    t = lambda doc, to, who="rita": world.client.post(world.url(f"/docs/{doc}/transition"), headers=world.h(who), json={"to": to})
    assert t("REQ-105", "approved").json()["status"] == "approved"
    assert t("REQ-105", "draft").status_code == 409  # approved -> draft is not allowed
    assert t("REQ-105", "superseded").json()["status"] == "superseded"
    assert t("REQ-105", "approved").status_code == 409
    assert world.client.get(world.url("/docs/REQ-105"), headers=world.h("victor")).json()["status"] == "superseded"
    assert t("REQ-104", "in_review", "victor").status_code == 403
    assert t("NOPE-1", "approved").status_code == 404


def test_T4_04_generated_docs_need_a_human_to_leave_unverified(world: World) -> None:
    require_approval(world)
    job = world.client.post(world.url("/import"), headers=world.h("alice"), json={}).json()
    assert job["state"] == "done", job
    queue = world.client.get(world.url("/review-queue"), headers=world.h("rita")).json()
    assert queue and all(i["trust"] in ("unverified", "agent_proposed") for i in queue if i["kind"] == "doc" and i["reason"].startswith("unverified"))
    assert world.client.post(world.url("/docs/ARC-OVERVIEW/transition"), headers=world.h("agent"), json={"to": "approved"}).status_code == 403
    ok = world.client.post(world.url("/docs/ARC-OVERVIEW/transition"), headers=world.h("rita"), json={"to": "approved"})
    assert ok.status_code == 200 and ok.json()["branch"].startswith("prodox/")
    assert world.client.get(world.url("/docs/ARC-OVERVIEW"), headers=world.h("victor")).json()["status"] == "approved"
    rejected = world.client.post(world.url("/docs/API-INVENTORY/transition"), headers=world.h("rita"), json={"to": "rejected"})
    assert rejected.status_code == 200
    assert world.client.get(world.url("/docs/API-INVENTORY"), headers=world.h("victor")).status_code == 404


def test_T6_01_twenty_agents_claim_100_tasks_each_exactly_once(world: World) -> None:
    conn, ctx = world.conn("dave")
    try:
        for i in range(100):
            agents.create_task(conn, ctx, f"Task {i}")
    finally:
        conn.close()
    claimed: list[str] = []
    errors: list[BaseException] = []
    lock = threading.Lock()

    def worker() -> None:
        c = db.connect(world.settings)  # one connection per thread
        try:
            tok = auth.authenticate(c, world.agent_token)
            cx = auth.resolve_ctx(c, tok, world.sample)
            db.set_tenant(c, cx.org_id, cx.project_id)
            for _ in range(5):
                got = agents.claim(c, cx)["task_id"]
                with lock:
                    claimed.append(got)
        except BaseException as exc:  # surfaced below
            errors.append(exc)
        finally:
            c.close()

    threads = [threading.Thread(target=worker) for _ in range(20)]
    [t.start() for t in threads]
    [t.join(timeout=120) for t in threads]
    assert not errors, errors
    assert len(claimed) == 100 and len(set(claimed)) == 100
    conn, ctx = world.conn("dave")
    try:
        states = [t["state"] for t in agents.list_tasks(conn, ctx) if t["title"].startswith("Task ")]
        assert states.count("claimed") == 100
        with pytest.raises(ProdoxError) as err:
            agents.claim(conn, ctx)
        assert err.value.code == "NOT_FOUND"
    finally:
        conn.close()


def test_T6_02_lease_expires_without_heartbeat_and_task_is_reclaimed(world: World) -> None:
    task = new_task(world)
    first = world.client.post(world.url(f"/tasks/{task}/claim"), headers=world.h("agent"), json={}).json()
    assert world.client.post(world.url(f"/tasks/{task}/claim"), headers=world.h("dave"), json={}).status_code == 409
    world.clock.advance(world.settings.lease_seconds - 10)
    beat = world.client.post(world.url(f"/tasks/{task}/heartbeat"), headers=world.h("agent"), json={"lease_id": first["lease_id"]})
    assert beat.status_code == 200 and beat.json()["lease_expires_at"] > first["lease_expires_at"]
    world.clock.advance(world.settings.lease_seconds + 1)  # no heartbeat for a full lease
    stale = world.client.post(world.url(f"/tasks/{task}/heartbeat"), headers=world.h("agent"), json={"lease_id": first["lease_id"]})
    assert stale.status_code == 409 and stale.json()["error"]["code"] == "LEASE_EXPIRED"
    second = world.client.post(world.url(f"/tasks/{task}/claim"), headers=world.h("dave"), json={})
    assert second.status_code == 200 and second.json()["lease_id"] != first["lease_id"]
    old_release = world.client.post(world.url(f"/tasks/{task}/release"), headers=world.h("agent"), json={"lease_id": first["lease_id"]})
    assert old_release.json()["error"]["code"] == "LEASE_EXPIRED"
    done = world.client.post(world.url(f"/tasks/{task}/release"), headers=world.h("dave"), json={"lease_id": second.json()["lease_id"], "done": True})
    assert done.json()["state"] == "done"


def test_soft_locks_warn_but_never_block(world: World) -> None:
    a, b = new_task(world, "A"), new_task(world, "B")
    first = world.client.post(world.url(f"/tasks/{a}/claim"), headers=world.h("agent"), json={"paths": ["src/billing/*"]}).json()
    second = world.client.post(world.url(f"/tasks/{b}/claim"), headers=world.h("dave"), json={"paths": ["src/billing/charge.py"]}).json()
    assert first["warnings"] == [] and second["warnings"] and second["warnings"][0]["task_id"] == a
    assert world.client.post(world.url(f"/tasks/{b}/claim"), headers=world.h("dave"), json={"paths": ["../etc"]}).status_code in (409, 422)


def test_T6_06_next_agent_resumes_from_the_handoff_alone(world: World) -> None:
    task = new_task(world, "Charge invoices exactly once")
    lease = world.client.post(world.url(f"/tasks/{task}/claim"), headers=world.h("agent"), json={}).json()["lease_id"]
    r = world.client.post(world.url("/handoffs"), headers=world.h("agent"), json={
        "task_id": task, "summary": "Added idempotency key column", "done": ["migration"], "next_steps": ["wire the retry loop"]})
    assert r.status_code == 200
    world.client.post(world.url(f"/tasks/{task}/release"), headers=world.h("agent"), json={"lease_id": lease})
    pack = world.client.get(world.url("/context-pack"), headers=world.h("dave"), params={"task_id": task}).json()
    assert pack["handoff"]["next_steps"] == ["wire the retry loop"]
    assert pack["items"][1]["kind"] == "handoff" and "idempotency key column" in pack["items"][1]["text"]


def test_T6_03_seeded_conflicting_decisions_are_detected(world: World) -> None:
    conn, ctx = world.conn("rita")
    try:
        rng = random.Random(3)
        for i in range(100):
            topic = rng.choice(["payments", "idempotency"])
            fm = {"id": f"ADR-{200 + i}", "title": f"Alternative {i}", "decision": f"Use approach {i}.", "topics": [topic, f"x{i}"]}
            found = agents.decision_conflicts(conn, fm, "main")
            assert [c["doc_id"] for c in found] == ["ADR-001"], fm
            assert agents.decision_conflicts(conn, {**fm, "links": {"supersedes": ["ADR-001"]}}, "main") == []
        unrelated = [("Choose the logging format", "Emit structured JSON logs with request identifiers.", ["logging"]),
                     ("Pick a UI font", "Use the system font stack on every platform.", ["ui"]),
                     ("Select a release cadence", "Ship a tagged release every second Tuesday.", ["release"])]
        for i, (title, decision, topics) in enumerate(unrelated * 33):
            assert agents.decision_conflicts(conn, {"id": f"ADR-{400 + i}", "title": title, "decision": decision, "topics": topics}, "main") == []
        similar = {"id": "ADR-999", "title": "Use idempotency keys for charges", "decision": "Every charge request carries an idempotency key and the server stores the first result.", "topics": ["other"]}
        assert agents.decision_conflicts(conn, similar, "main")[0]["reason"] == "decision text is very similar"
    finally:
        conn.close()


def test_agent_adr_conflict_is_rejected_and_human_gets_a_warning(world: World) -> None:
    require_approval(world)
    task = new_task(world)
    content = adr("ADR-050", "Skip idempotency", "Retry blindly.", ["payments"])
    body = {"path": "docs/adr/ADR-050.md", "content": content, "task_id": task, "rationale": "r", "model": "m"}
    r = world.client.post(world.url("/proposals"), headers=world.h("agent"), json=body)
    assert r.status_code == 409 and r.json()["error"]["code"] == "CONFLICT" and "ADR-001" in r.json()["error"]["message"]
    human = world.client.post(world.url("/proposals"), headers=world.h("dave"), json={**body, "task_id": None})
    assert human.status_code == 200 and "ADR-001" in human.json()["warnings"][0]
    superseding = adr("ADR-051", "Replace idempotency", "Use a ledger.", ["payments"], supersedes=["ADR-001"])
    assert world.client.post(world.url("/proposals"), headers=world.h("agent"), json={**body, "path": "docs/adr/ADR-051.md", "content": superseding}).status_code == 200


def test_T6_04_code_change_marks_linked_doc_stale_and_opens_a_fix_task(world: World) -> None:
    charge = (world.sample_repo / "src/billing/charge.py").read_text(encoding="utf-8")
    commit_change(world.sample_repo, "src/billing/charge.py", charge.replace("return True\n\n\ndef refund", "return invoice.amount_cents > 0\n\n\ndef refund"))
    sync = world.client.post(world.url("/sync"), headers=world.h("alice"), json={}).json()["result"]
    assert sync["stale"] == ["REQ-104"]
    doc = world.client.get(world.url("/docs/REQ-104"), headers=world.h("victor")).json()
    assert doc["stale"] is True
    tasks = world.client.get(world.url("/tasks"), headers=world.h("victor")).json()
    fix = [t for t in tasks if t["title"] == "Update REQ-104 for change in src/billing/charge.py"]
    assert len(fix) == 1 and fix[0]["requirement_ids"] == ["REQ-104"]
    queue = world.client.get(world.url("/review-queue"), headers=world.h("rita")).json()
    assert any(i["doc_id"] == "REQ-104" and i["reason"] == "linked code changed" for i in queue)
    world.client.post(world.url("/sync"), headers=world.h("alice"), json={})  # a second sync neither duplicates nor clears it
    assert len([t for t in world.client.get(world.url("/tasks"), headers=world.h("victor")).json() if t["kind"] == "drift"]) == 1
    assert world.client.get(world.url("/docs/REQ-104"), headers=world.h("victor")).json()["stale"] is True
    hit = world.client.get(world.url("/search"), headers=world.h("victor"), params={"q": "REQ-104"}).json()["results"][0]
    assert hit["doc_id"] == "REQ-104" and hit["stale"] is True  # exact ID still first, flagged stale

    fm = doc["fm"]
    fm["version"] = 2
    commit_change(world.sample_repo, doc["path"], serialize(fm, doc["body"] + "\nCharging now reports success only for positive amounts.\n"))
    world.client.post(world.url("/sync"), headers=world.h("alice"), json={})
    assert world.client.get(world.url("/docs/REQ-104"), headers=world.h("victor")).json()["stale"] is False


class _Files:
    def __init__(self, files: dict[str, str]):
        self.files = files

    def list_docs(self) -> list[str]:
        return []

    def read(self, path: str) -> str | None:
        return self.files.get(path)


def test_T6_04_200_seeded_changes_to_linked_code_are_detected() -> None:
    rng = random.Random(11)
    n_funcs = 10

    def source(constants: list[int]) -> str:
        return "\n\n".join(f"def fn_{i}(x):\n    return x + {constants[i]}\n" for i in range(n_funcs))

    constants = list(range(n_funcs))
    base = _Files({"m.py": source(constants)})
    for _ in range(200):
        target = rng.randrange(n_funcs)
        changed = constants.copy()
        changed[target] += rng.randint(1, 50)
        head = _Files({"m.py": source(changed)})
        assert ingest.code_hash(base, f"m.py#fn_{target}") != ingest.code_hash(head, f"m.py#fn_{target}")
        other = (target + 1) % n_funcs
        assert ingest.code_hash(base, f"m.py#fn_{other}") == ingest.code_hash(head, f"m.py#fn_{other}")


def test_drift_check_for_ci(world: World) -> None:
    git = LocalGit(world.sample_repo)
    base = git.rev_parse("main")
    charge = (world.sample_repo / "src/billing/charge.py").read_text(encoding="utf-8")
    commit_change(world.sample_repo, "src/billing/charge.py", charge.replace('"amount must be positive"', '"amount must be above zero"'))
    drift = ingest.drift_check(world.sample_repo, base, "main")
    assert [d["doc_id"] for d in drift] == ["REQ-104"]
    head = git.rev_parse("main")
    commit_change(world.sample_repo, "src/billing/charge.py", charge.replace('"amount must be positive"', '"amount must be above zero"').replace("def refund", "def refund_all"))
    assert ingest.drift_check(world.sample_repo, head, "main") == []  # the linked symbol did not change
    doc = world.sample_repo / "docs/requirements/REQ-104.md"
    commit_change(world.sample_repo, "docs/requirements/REQ-104.md", doc.read_text(encoding="utf-8") + "\nReviewed.\n")
    assert ingest.drift_check(world.sample_repo, base, "main") == []  # the doc moved with the code


def test_T6_07_100_near_duplicate_docs_are_rejected_for_agents(world: World) -> None:
    require_approval(world)
    conn, ctx = world.conn("agent")
    task = agents.create_task(world.conn("dave")[0], world.conn("dave")[1], "dup")["id"]
    try:
        base = ("The billing service shall charge each confirmed invoice exactly once within 2 seconds of confirmation. "
                "Double charges cause refunds and support load.")
        rejected = 0
        for i in range(100):
            text = base + (f" Note {i}." if i % 2 else "")
            content = guide(f"GUIDE-{500 + i}", "Charge each invoice exactly once", f"# Charge each invoice exactly once\n\n## Requirement\n\n{text}\n\n## Rationale\n\nDouble charges cause refunds and support load.\n")
            with pytest.raises(ProdoxError) as err:
                agents.propose(conn, ctx, path=f"docs/guides/GUIDE-{500 + i}.md", content=content, task_id=task, rationale="r", model="m")
            assert err.value.code == "DUPLICATE"
            rejected += 1
        assert rejected == 100
        assert db.one(conn, "SELECT COUNT(*) AS n FROM t_proposals")["n"] == 0
    finally:
        conn.close()
    human_conn, human = world.conn("dave")
    try:
        out = agents.propose(human_conn, human, path="docs/guides/GUIDE-600.md", content=content, rationale="r")
        assert out["warnings"] and "near-duplicate" in out["warnings"][0]
    finally:
        human_conn.close()


def test_doc_budget_limits_new_docs_per_task(world: World) -> None:
    require_approval(world)
    task = new_task(world)
    topics = ["quokka habitats", "zeppelin schedules", "marmalade recipes", "volcano drills", "origami folds", "tundra routes"]
    for i, topic in enumerate(topics):
        r = propose_http(world, "agent", f"GUIDE-70{i}", task, f"{topic} " * 12 + f"unique {i * 977}")
        if i < world.settings.doc_budget:
            assert r.status_code == 200, r.text
        else:
            assert r.status_code == 429 and r.json()["error"]["code"] == "BUDGET_EXCEEDED"


def test_proposal_input_validation(world: World) -> None:
    task = new_task(world)
    good = guide("GUIDE-800", "Valid", "# Valid\n\nText.\n")
    base = {"task_id": task, "rationale": "r", "model": "m"}
    cases = [
        {"path": "docs/../secrets.md", "content": good}, {"path": "src/app.py", "content": good}, {"path": "/etc/x.md", "content": good},
        {"path": "docs/guides/GUIDE-800.md", "content": "no front matter"},
        {"path": "docs/guides/GUIDE-800.md", "content": good, "doc_id": "GUIDE-801"},
        {"path": "docs/guides/GUIDE-800.md", "content": good + "key AKIAABCDEFGHIJKLMNOP"},
        {"path": "docs/requirements/REQ-800.md", "content": serialize({"id": "REQ-800", "type": "requirement", "title": "t", "status": "draft", "owner": "o", "version": 1,
                                                                    "priority": "must", "verification": "test", "acceptance": []}, "## Requirement\n\nIt is fast.\n")},
        {"path": "docs/guides/GUIDE-800.md", "content": good, "task_id": "TASK-missing"},
        {"path": "docs/requirements/OTHER.md", "content": serialize({"id": "REQ-104", "type": "requirement", "title": "t", "status": "draft", "owner": "o", "version": 1,
                                                                   "priority": "must", "verification": "test", "acceptance": ["in 1 s"]}, "## Requirement\n\nThe system shall act in 1 s.\n")},
    ]
    for case in cases:
        r = world.client.post(world.url("/proposals"), headers=world.h("agent"), json={**base, **case})
        assert r.status_code in (404, 422), (case["path"], r.status_code, r.text)
