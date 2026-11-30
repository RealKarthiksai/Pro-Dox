"""Importer, gap report, review queue and cross-project impact (T4-01, T4-03, T4-05, T4-06)."""
from __future__ import annotations

import re
from pathlib import Path

import pytest

from prodox import importer
from prodox.gitio import LocalGit, init_repo

from conftest import World, commit_change, require_approval

SOURCE_BULLET = re.compile(r"\(\[src\]\(([^#)]+)#L(\d+)-L(\d+)\)\)$")


def _import(world: World) -> dict:
    job = world.client.post(world.url("/import"), headers=world.h("alice"), json={}).json()
    assert job["state"] == "done", job
    return job["result"]


def test_T4_03_every_generated_statement_has_a_resolvable_source(world: World) -> None:
    require_approval(world)
    result = _import(world)
    assert {"ARC-OVERVIEW", "API-INVENTORY", "MOD-billing", "MOD-api", "MOD-web", "GL-001"} <= set(result["generated"])
    repo = world.sample_repo
    checked = 0
    for doc_id in result["generated"]:
        doc = world.client.get(world.url(f"/docs/{doc_id}"), headers=world.h("rita")).json()
        assert doc["status"] == "unverified" and doc["trust"] == "unverified" and doc["source"] == "generated"
        assert 0 < doc["confidence"] <= 1
        in_fence = False
        for line in doc["body"].splitlines():
            if line.startswith("```"):
                in_fence = not in_fence
                continue
            if in_fence or not line.strip() or line.startswith("#"):
                continue
            m = SOURCE_BULLET.search(line)
            assert line.startswith("- ") and m, f"{doc_id}: statement without a source: {line!r}"
            path, start, end = m.group(1), int(m.group(2)), int(m.group(3))
            total = len((repo / path).read_text(encoding="utf-8").splitlines())
            assert 1 <= start <= end <= total, (doc_id, line)
            checked += 1
    assert checked >= 20


def test_import_report_review_queue_is_ranked_by_churn_and_fan_in(world: World) -> None:
    require_approval(world)
    commit_change(world.sample_repo, "src/billing/charge.py", (world.sample_repo / "src/billing/charge.py").read_text(encoding="utf-8") + "\n# touched\n")
    result = _import(world)
    queue = result["review_queue"]
    modules = [i["doc_id"] for i in queue if i["doc_id"].startswith("MOD-")]
    assert modules[0] == "MOD-billing"  # imported by `api`; three file changes
    billing = world.client.get(world.url("/docs/MOD-billing"), headers=world.h("rita")).json()
    assert billing["meta"]["fan_in"] == 1 and billing["meta"]["churn"] == 3 and billing["meta"]["priority"] == 8
    assert "MOD-api" in {i["doc_id"] for i in queue}
    mod_priorities = [i["priority"] for i in queue if i["doc_id"].startswith("MOD-")]
    assert mod_priorities == sorted(mod_priorities, reverse=True)
    # re-importing replaces unverified docs and never touches human-approved ones
    again = _import(world)
    assert "REQ-104" not in again["generated"] and set(again["generated"]) == set(result["generated"])


def test_gap_report_lists_missing_documents_and_ignores_generated_ones(world: World) -> None:
    before = world.client.get(world.url("/gap-report"), headers=world.h("victor")).json()
    assert {"data-model", "glossary", "test-spec", "changelog", "conventions"} <= set(before["missing"])
    assert not {"prd", "requirement", "architecture", "adr", "api"} & set(before["missing"])
    result = _import(world)
    assert {"glossary", "data-model", "test-spec", "changelog"} <= set(result["gap_report"]["missing"])  # generated docs do not count
    ent = world.client.get(world.url("/gap-report"), headers=world.h("victor"), params={"profile": "enterprise"}).json()
    assert {"module", "threat", "risk"} <= set(ent["missing"])


def test_T4_05_removing_known_docs_shows_up_as_gaps(world: World) -> None:
    git = LocalGit(world.sample_repo)
    git._run("rm", "-q", "-r", "docs/adr", "docs/prd")
    git._run("-c", "user.name=D", "-c", "user.email=d@x.io", "commit", "--no-verify", "-m", "remove")
    world.client.post(world.url("/sync"), headers=world.h("alice"), json={})
    missing = world.client.get(world.url("/gap-report"), headers=world.h("victor")).json()["missing"]
    assert {"adr", "prd"} <= set(missing)
    commit_change(world.sample_repo, "CHANGELOG.md", "# Changelog\n\n## 1.0.0\n\n- First release.\n")
    assert "changelog" not in world.client.get(world.url("/gap-report"), headers=world.h("victor")).json()["missing"]


def test_T4_06_contract_change_lists_dependents_in_readable_projects_only(world: World) -> None:
    owner = world.client.get(world.url("/impact"), headers=world.h("alice"), params={"doc_id": "REQ-104"}).json()
    assert [(i["project"], i["doc_id"]) for i in owner] == [("other", "REQ-901")]
    assert world.client.get(world.url("/impact"), headers=world.h("rita"), params={"doc_id": "REQ-104"}).json() == []  # no access to `other`
    assert world.client.get(world.url("/impact"), headers=world.h("agent"), params={"doc_id": "REQ-104"}).json() == []
    assert world.client.get(world.url("/impact"), headers=world.h("alice"), params={"doc_id": "REQ-105"}).json() == []
    assert world.client.get(world.url("/impact", "other"), headers=world.h("rita"), params={"doc_id": "REQ-900"}).status_code == 403
    r = world.client.post(world.url("/members", "other"), headers=world.h("alice"), json={"email": "rita@acme.test", "role": "viewer"})
    assert r.status_code == 200  # once rita can read `other`, the dependent becomes visible to her
    assert len(world.client.get(world.url("/impact"), headers=world.h("rita"), params={"doc_id": "REQ-104"}).json()) == 1


@pytest.fixture
def polyglot(tmp_path: Path) -> Path:
    files = {
        "ts/src/orders/order.ts": "import { price } from '../pricing/price';\nexport class Order {\n  total(): number {\n    return price(1);\n  }\n}\n",
        "ts/src/pricing/price.ts": "export function price(n: number): number {\n  return n * 2;\n}\nexport interface Quote { id: string }\n",
        "go/cmd/main.go": "package main\n\nfunc main() {\n\trun()\n}\n\nfunc run() {}\n",
        "go/pkg/util/util.go": "package util\n\ntype Config struct {\n\tName string\n}\n\nfunc Add(a, b int) int {\n\treturn a + b\n}\n",
        "java/src/main/java/com/x/App.java": "public class App {\n    public static void main(String[] args) {\n        System.out.println(\"hi\");\n    }\n}\n",
        "py/src/svc/core.py": "class Core:\n    def run(self):\n        return 1\n\n\ndef helper():\n    return 2\n",
        "py/src/svc/__init__.py": "",
        "mono/packages/a/src/alpha/a.py": "from beta import b\n\n\ndef a():\n    return b()\n",
        "mono/packages/b/src/beta/b.py": "def b():\n    return 1\n",
        "node_modules/skip/index.js": "export function skipped() {}\n",
        "api/openapi.yaml": "openapi: 3.1.0\npaths:\n  /x:\n    get:\n      responses: {}\n",
        "db/schema.sql": "CREATE TABLE orders (id INT);\n",
        "package.json": '{\n  "scripts": {\n    "test": "jest"\n  }\n}\n',
    }
    for rel, text in files.items():
        p = tmp_path / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8", newline="\n")
    init_repo(tmp_path)
    return tmp_path


def test_T4_01_scanner_handles_typescript_python_go_java_and_monorepos(polyglot: Path) -> None:
    scan = importer.scan_repo(LocalGit(polyglot), "main")
    names = {f: {s.name for s in syms} for f, syms in scan.symbols.items()}
    assert {"Order"} <= names["ts/src/orders/order.ts"]
    assert {"price", "Quote"} <= names["ts/src/pricing/price.ts"]
    assert {"main", "run"} <= names["go/cmd/main.go"] and {"Config", "Add"} <= names["go/pkg/util/util.go"]
    assert {"App", "main"} <= names["java/src/main/java/com/x/App.java"]
    assert {"Core", "Core.run", "helper"} <= names["py/src/svc/core.py"]
    assert not any("node_modules" in f for f in scan.files)
    assert ("orders", "pricing") in scan.edges and ("alpha", "beta") in scan.edges
    assert scan.fan_in["pricing"] == 1 and scan.has_api
    assert {"orders", "pricing", "svc", "alpha", "beta"} <= set(scan.modules)
    inventory = importer._api_inventory(scan)
    assert inventory and "`GET /x` (OpenAPI)" in inventory.body
    assert importer._data_model(scan) and "`orders`" in importer._data_model(scan).body
    assert importer._conventions(scan) and "npm script `test`" in importer._conventions(scan).body
