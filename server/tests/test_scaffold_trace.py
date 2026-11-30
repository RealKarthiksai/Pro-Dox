"""Scaffold, task generation, traceability and the release gate (T5-02, T5-04)."""
from __future__ import annotations

import json
from pathlib import Path

import pytest
import yaml

from prodox import db, scaffold
from prodox.cli import main
from prodox.errors import ProdoxError
from prodox.ingest import lint_tree

from conftest import World


@pytest.mark.parametrize("profile,extra", [("standard", set()), ("enterprise", {"RISK-001", "THREAT-001", "GUIDE-001"}),
                                           ("safety", {"RISK-001", "THREAT-001", "GUIDE-001", "HAZ-001", "SC-001"})])
def test_scaffold_profiles_lint_clean_and_connect_agents_safely(tmp_path: Path, profile: str, extra: set[str]) -> None:
    written = scaffold.write_scaffold(tmp_path / profile, "Acme Shop", profile)
    docs = {Path(p).stem for p in written if p.startswith("docs/")}
    assert {"PRD-001", "REQ-001", "ARC-001", "ADR-001", "API-001", "GL-001", "RB-001", "TS-001"} <= docs and extra <= docs
    assert {"AGENTS.md", "CLAUDE.md", ".mcp.json", ".prodox/config.yaml", "api/openapi.yaml"} <= set(written)
    report = lint_tree(tmp_path / profile / "docs")
    assert report and not [i for issues in report.values() for i in issues if i["level"] == "error"]
    mcp = json.loads((tmp_path / profile / ".mcp.json").read_text(encoding="utf-8"))
    assert mcp["mcpServers"]["prodox"]["env"]["PRODOX_TOKEN"] == "${PRODOX_TOKEN}"
    assert "pdx_" not in (tmp_path / profile / ".mcp.json").read_text(encoding="utf-8")
    spec = yaml.safe_load((tmp_path / profile / "api/openapi.yaml").read_text(encoding="utf-8"))  # T5-04: valid OpenAPI 3.1
    assert spec["openapi"].startswith("3.1") and "/health" in spec["paths"]
    assert yaml.safe_load((tmp_path / profile / ".prodox/config.yaml").read_text(encoding="utf-8"))["profile"] == profile


def test_scaffold_cli_and_invalid_profile(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as exit_info:
        main(["scaffold", str(tmp_path / "repo"), "--profile", "enterprise", "--name", "Demo"])
    assert exit_info.value.code == 0 and (tmp_path / "repo/docs/risk/RISK-001.md").exists()
    with pytest.raises(ProdoxError):
        scaffold.scaffold_files("x", "bogus")


def test_generate_tasks_one_per_requirement_and_idempotent(world: World) -> None:
    first = world.client.post(world.url("/tasks/generate"), headers=world.h("dave"), json={}).json()["created"]
    assert sorted(t["requirement"] for t in first) == ["REQ-104", "REQ-105"]
    assert world.client.post(world.url("/tasks/generate"), headers=world.h("dave"), json={}).json()["created"] == []
    tasks = {t["doc_id"]: t for t in world.client.get(world.url("/tasks"), headers=world.h("victor")).json() if t["kind"] == "requirement"}
    assert tasks["REQ-104"]["requirement_ids"] == ["REQ-104"]
    assert world.client.post(world.url("/tasks/generate"), headers=world.h("victor"), json={}).status_code == 403


JUNIT = """<testsuite tests="3">
  <testcase classname="tests.test_billing" name="test_REQ_104_charges_once"/>
  <testcase classname="tests.test_billing" name="test_req_105_retries"><failure message="boom"/></testcase>
  <testcase classname="tests.test_search" name="test_T2_02_isolation"/>
</testsuite>"""


def test_trace_matrix_links_requirements_tasks_tests_and_results(world: World) -> None:
    world.client.post(world.url("/tasks/generate"), headers=world.h("dave"), json={})
    world.client.post(world.url("/test-results"), headers=world.h("rita"), json={"junit": JUNIT})
    rows = {r["requirement"]: r for r in world.client.get(world.url("/trace"), headers=world.h("victor")).json()}
    assert rows["REQ-104"]["last_result"] == "pass" and rows["REQ-104"]["tests"] == ["T2-02"] and rows["REQ-104"]["tasks"]
    assert rows["REQ-105"]["last_result"] == "fail"


def test_T5_02_release_check_standard_warns_and_enterprise_blocks(world: World) -> None:
    conn, ctx = world.conn("alice")
    try:
        warn = scaffold.release_check(conn, ctx, '<testsuite><testcase name="test_unrelated"/></testsuite>')
        assert warn["missing_passing_test"] == ["REQ-104"] and warn["exit_code"] == 0 and warn["level"] == "warning"
        conn.execute("UPDATE projects SET profile = 'enterprise' WHERE id = ?", (ctx.project_id,))
        blocked = scaffold.release_check(conn, ctx, '<testsuite><testcase name="test_unrelated"/></testsuite>')
        assert blocked["exit_code"] == 1 and not blocked["ok"]
        passing = scaffold.release_check(conn, ctx, '<testsuite><testcase name="test_req_104_charge"/></testsuite>')
        assert passing["exit_code"] == 0 and passing["missing_passing_test"] == []
        failing = scaffold.release_check(conn, ctx, '<testsuite><testcase name="test_req_104_charge"><error/></testcase></testsuite>')
        assert failing["exit_code"] == 1
    finally:
        conn.close()


def test_release_check_cli_exit_codes(world: World, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PRODOX_DATA_DIR", str(world.settings.data_dir))
    monkeypatch.setenv("PRODOX_TOKEN", world.tokens["alice"])
    conn = db.connect(world.settings)
    conn.execute("UPDATE projects SET profile = 'enterprise'")
    conn.close()
    bad, good = tmp_path / "bad.xml", tmp_path / "good.xml"
    bad.write_text('<testsuite><testcase name="test_x"/></testsuite>', encoding="utf-8")
    good.write_text('<testsuite><testcase name="test_req_104_ok"/></testsuite>', encoding="utf-8")
    for junit, code in ((bad, 1), (good, 0)):
        with pytest.raises(SystemExit) as exit_info:
            main(["release-check", "--junit", str(junit), "--project", world.sample])
        assert exit_info.value.code == code


def test_junit_rejects_entities_and_garbage() -> None:
    for xml in ('<!DOCTYPE x [<!ENTITY a "b">]><testsuite><testcase name="t"/></testsuite>', "not xml", "<testsuite/>"):
        with pytest.raises(ProdoxError):
            scaffold.parse_junit(xml)
