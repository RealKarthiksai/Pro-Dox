"""Tenant isolation, permissions and hardening of the API surface (T0-01, T0-02, T2-02, T3-02)."""
from __future__ import annotations

import random
import re
import shutil
import sqlite3

import pytest
from fastapi.testclient import TestClient

from prodox import auth, db, ingest, search
from prodox.api import create_app

from conftest import LOCAL, World


def _outsider(world: World) -> dict[str, str]:
    """A reviewer of project `other` only."""
    r = world.client.post(world.url("/members", "other"), headers=world.h("alice"),
                          json={"email": "olga@acme.test", "role": "reviewer"})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def _all_routes(routes):
    for route in routes:
        inner = getattr(route, "original_router", None)  # FastAPI wraps included routers
        if inner is not None:
            yield from _all_routes(inner.routes)
        else:
            yield route


def _project_routes(world: World):
    for route in _all_routes(world.client.app.routes):
        path = getattr(route, "path", "")
        if "{pid}" in path:
            for method in sorted(route.methods - {"HEAD", "OPTIONS"}):
                yield method, re.sub(r"\{[^}]+\}", lambda m: world.sample if m.group(0) == "{pid}" else "x", path)


def test_T0_01_member_of_project_b_gets_403_on_every_project_a_endpoint(world: World) -> None:
    headers = _outsider(world)
    probed = 0
    for method, url in _project_routes(world):
        r = world.client.request(method, url, headers=headers, json={} if method != "GET" else None)
        assert r.status_code == 403, (method, url, r.status_code, r.text)
        assert r.json() == {"error": {"code": "FORBIDDEN", "message": "no access to this project"}}, (method, url)
        probed += 1
    assert probed >= 30  # every route declared with {pid} was exercised, including future ones


def test_T0_01_unauthenticated_and_unknown_projects(world: World) -> None:
    for method, url in _project_routes(world):
        r = world.client.request(method, url, json={} if method != "GET" else None)
        assert r.status_code == 401, (method, url)
    r = world.client.get("/api/projects/p_doesnotexist/docs", headers=world.h("alice"))
    assert r.status_code == 403  # unknown looks the same as foreign


def test_T0_02_query_without_tenant_returns_zero_rows(world: World) -> None:
    conn = db.connect(world.settings)
    try:
        assert conn.execute("SELECT COUNT(*) FROM docs").fetchone()[0] > 0
        for table in db.TENANT_TABLES:
            assert conn.execute(f"SELECT COUNT(*) FROM t_{table}").fetchone()[0] == 0, table
        db.set_tenant(conn, "acme", world.other)
        ids = {r["doc_id"] for r in conn.execute("SELECT doc_id FROM t_docs")}
        assert ids == {"REQ-900", "REQ-901"}
    finally:
        conn.close()


def _second_org(world: World) -> tuple[str, str]:
    conn = db.connect(world.settings)
    try:
        _, raw = auth.bootstrap_org(conn, "zeta", "Zeta", "zed@zeta.test")
        octx = auth.org_ctx(conn, auth.authenticate(conn, raw))
        repo = world.settings.repos_dir / "zeta"
        shutil.copytree(world.settings.repos_dir / "other", repo)
        project = auth.create_project(conn, octx, "zeta", "zproj", "standard", str(repo))
        ctx = auth.resolve_ctx(conn, auth.authenticate(conn, raw), project["id"])
        db.set_tenant(conn, ctx.org_id, ctx.project_id)
        ingest.sync_project(conn, ctx)
    finally:
        conn.close()
    return raw, project["id"]


def test_T2_02_random_cross_tenant_queries_leak_nothing(world: World) -> None:
    _second_org(world)
    conn, ctx = world.conn("alice", "sample")
    try:
        sample_ids = {d["doc_id"] for d in db.rows(conn, "SELECT doc_id FROM t_docs")}
        foreign_ids = {"REQ-900", "REQ-901"}
        vocab = ["export", "reports", "rows", "seconds", "invoice", "bill", "REQ-900", "REQ-901", "sample:REQ-104", "zeta", "zproj",
                 "charge", "exactly", "once", "idempotency", "runbook", "payments", "retry", "refund", "cart", "price"]
        rng = random.Random(7)
        for _ in range(1000):
            q = " ".join(rng.choices(vocab, k=rng.randint(1, 4)))
            for hit in search.search(conn, ctx, q, "main", 8, include_drafts=True, include_history=True):
                assert hit["doc_id"] in sample_ids and hit["doc_id"] not in foreign_ids, (q, hit["doc_id"])
    finally:
        conn.close()
    # the same holds through HTTP for a viewer, and another org's token is rejected outright
    r = world.client.get(world.url("/search"), headers=world.h("victor"), params={"q": "REQ-900 export reports"})
    assert all(h["doc_id"] not in ("REQ-900", "REQ-901") for h in r.json()["results"])


def test_T2_02_other_orgs_token_is_forbidden(world: World) -> None:
    raw, _ = _second_org(world)
    r = world.client.get(world.url("/docs"), headers={"Authorization": f"Bearer {raw}"})
    assert r.status_code == 403


def test_T3_02_agent_token_is_bound_to_one_project(world: World) -> None:
    assert world.client.get(world.url("/docs", "other"), headers=world.h("agent")).status_code == 403
    assert world.client.get(world.url("/docs"), headers=world.h("agent")).status_code == 200


def test_T3_02_read_only_agent_cannot_propose_or_claim(world: World) -> None:
    r = world.client.post(world.url("/agent-tokens"), headers=world.h("alice"), json={"label": "ro", "scopes": ["read"]})
    ro = {"Authorization": f"Bearer {r.json()['token']}"}
    assert world.client.get(world.url("/docs"), headers=ro).status_code == 200
    body = {"path": "docs/guides/GUIDE-9.md", "content": "x", "task_id": "t", "rationale": "r"}
    assert world.client.post(world.url("/proposals"), headers=ro, json=body).status_code == 403
    assert world.client.post(world.url("/tasks/next/claim"), headers=ro, json={}).status_code == 403


def test_T3_02_agent_token_expires_after_30_days(world: World) -> None:
    assert world.client.get(world.url("/docs"), headers=world.h("agent")).status_code == 200
    world.clock.advance(31 * 86400)
    assert world.client.get(world.url("/docs"), headers=world.h("agent")).status_code == 401


def test_audit_is_append_only(world: World) -> None:
    conn = db.connect(world.settings)
    try:
        assert conn.execute("SELECT COUNT(*) FROM audit").fetchone()[0] > 0
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute("UPDATE audit SET action = 'tampered'")
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute("DELETE FROM audit")
    finally:
        conn.close()


def test_every_write_is_audited(world: World) -> None:
    def count() -> int:
        c, _ = world.conn("alice")
        try:
            return c.execute("SELECT COUNT(*) FROM t_audit").fetchone()[0]
        finally:
            c.close()

    writes = [
        ("/sync", {}), ("/tasks", {"title": "Audit me"}), ("/tasks/generate", {}),
        ("/agent-tokens", {"label": "x", "scopes": ["read"]}), ("/members", {"email": "zoe@acme.test", "role": "viewer"}),
        ("/connect-agents", {}),
    ]
    for path, body in writes:
        before = count()
        r = world.client.post(world.url(path), headers=world.h("alice"), json=body)
        assert r.status_code == 200, (path, r.text)
        assert count() > before, path
    log = world.client.get(world.url("/audit"), headers=world.h("alice"))
    assert log.status_code == 200 and "create_task" in log.text
    assert world.client.get(world.url("/audit"), headers=world.h("rita")).status_code == 403


def test_rate_limit_returns_429(world: World) -> None:
    from prodox.config import Settings

    tight = Settings(data_dir=world.settings.data_dir, inline_jobs=True, clock=world.clock, rate_rps=1.0, rate_burst=5)
    client = TestClient(create_app(tight), base_url=LOCAL)
    codes = [client.get("/api/projects", headers=world.h("alice")).status_code for _ in range(12)]
    assert 200 in codes and 429 in codes
    r = client.get("/api/projects", headers=world.h("alice"))
    assert r.status_code == 429 and r.json()["error"]["code"] == "RATE_LIMITED"


def test_error_envelope_for_invalid_input(world: World) -> None:
    r = world.client.post(world.url("/proposals"), headers=world.h("dave"), json={"path": 5})
    assert r.status_code == 422 and r.json()["error"]["code"] == "INVALID_INPUT"


def test_backup_and_restore(world: World, tmp_path) -> None:
    out = tmp_path / "bk" / "prodox.bak"
    db.backup(world.settings, out)
    conn = db.connect(world.settings)
    conn.execute("INSERT INTO orgs(id, name, created_at) VALUES ('temp', 'Temp', 'now')")
    conn.close()
    db.restore(world.settings, out)
    conn = db.connect(world.settings)
    try:
        assert conn.execute("SELECT COUNT(*) FROM orgs WHERE id = 'temp'").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM docs").fetchone()[0] > 0
    finally:
        conn.close()


def test_export_returns_every_document_as_original_markdown(world: World) -> None:
    import io
    import zipfile

    from prodox.demo import SAMPLE_REPO

    r = world.client.get(world.url("/export"), headers=world.h("victor"))
    assert r.status_code == 200 and r.headers["content-type"] == "application/zip"
    zf = zipfile.ZipFile(io.BytesIO(r.content))
    names = [n for n in zf.namelist()]
    assert "docs/requirements/REQ-104.md" in names
    for name in names:  # byte-identical: T1-01 style round trip through the database
        assert zf.read(name).decode("utf-8") == (SAMPLE_REPO / name).read_text(encoding="utf-8"), name
    assert world.client.get(world.url("/export", "other"), headers=world.h("victor")).status_code == 403
