"""End-to-end check against a real `uvicorn prodox.api:app` process.

Run from `server/`:  uv run python scripts/e2e.py   ->  prints "E2E OK" and exits 0.
"""
from __future__ import annotations

import http.client
import json
import os
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

from prodox.demo import SAMPLE_REPO, copy_repo
from prodox.gitio import LocalGit, init_repo

HOST, PORT = "127.0.0.1", 8765


class Api:
    def __init__(self) -> None:
        self.conn = http.client.HTTPConnection(HOST, PORT, timeout=60)

    def call(self, method: str, path: str, token: str | None = None, body: Any = None) -> tuple[int, Any]:
        headers = {"Content-Type": "application/json"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        self.conn.request(method, path, json.dumps(body) if body is not None else None, headers)
        resp = self.conn.getresponse()
        raw = resp.read()
        return resp.status, (json.loads(raw) if raw else None)


def check(cond: bool, message: str) -> None:
    if not cond:
        raise SystemExit(f"E2E FAIL: {message}")
    print(f"  ok  {message}")


def wait_for_job(api: Api, token: str, pid: str, job: dict[str, Any]) -> dict[str, Any]:
    for _ in range(100):
        if job["state"] in ("done", "failed"):
            return job
        time.sleep(0.2)
        _, job = api.call("GET", f"/api/projects/{pid}/jobs/{job['id']}", token)
    raise SystemExit("E2E FAIL: job did not finish")


def commit(repo: Path, rel: str, text: str, message: str) -> None:
    (repo / rel).write_text(text, encoding="utf-8", newline="\n")
    git = LocalGit(repo)
    git._run("add", "-A")
    git._run("-c", "user.name=Dev", "-c", "user.email=dev@example.com", "commit", "--no-verify", "-m", message)


def main() -> None:
    work = Path(tempfile.mkdtemp(prefix="prodox-e2e-"))
    data = work / "data"
    env = {**os.environ, "PRODOX_DATA_DIR": str(data), "PRODOX_RATE_RPS": "100000", "PRODOX_RATE_BURST": "100000",
           "PYTHONIOENCODING": "utf-8", "PRODOX_LLM_PROVIDER": "none"}

    boot = subprocess.run([sys.executable, "-m", "prodox", "bootstrap", "--org", "e2e", "--owner-email", "owner@e2e.test"],
                          env=env, capture_output=True, text=True, check=True)
    owner = json.loads(boot.stdout)["token"]
    repo = copy_repo(SAMPLE_REPO, data / "repos" / "sample-repo")
    init_repo(repo)
    other_repo = data / "repos" / "other-repo"
    (other_repo / "docs").mkdir(parents=True)
    init_repo(other_repo)

    server = subprocess.Popen([sys.executable, "-m", "uvicorn", "prodox.api:app", "--host", HOST, "--port", str(PORT), "--log-level", "warning"], env=env)
    try:
        api = Api()
        for _ in range(100):
            try:
                if api.call("GET", "/api/health")[0] == 200:
                    break
            except OSError:
                api = Api()
                time.sleep(0.2)
        else:
            raise SystemExit("E2E FAIL: server did not start")
        print("server up")

        status, sample = api.call("POST", "/api/orgs/e2e/projects", owner, {"name": "sample", "repo_path": str(repo)})
        check(status == 200, "create project sample")
        _, other = api.call("POST", "/api/orgs/e2e/projects", owner, {"name": "other", "repo_path": str(other_repo)})
        pid, oid = sample["id"], other["id"]
        base = f"/api/projects/{pid}"

        tokens = {}
        for name, role, project in (("viewer", "viewer", pid), ("reviewer", "reviewer", pid), ("dev", "developer", pid), ("outsider", "reviewer", oid)):
            status, member = api.call("POST", f"/api/projects/{project}/members", owner, {"email": f"{name}@e2e.test", "role": role})
            check(status == 200, f"add {name}")
            tokens[name] = member["token"]
        _, agent = api.call("POST", f"{base}/agent-tokens", owner, {"label": "e2e-agent", "scopes": ["read", "propose", "claim"]})
        agent_token = agent["token"]

        _, job = api.call("POST", f"{base}/import", owner, {})
        job = wait_for_job(api, owner, pid, job)
        check(job["state"] == "done", "import repo")
        missing = set(job["result"]["gap_report"]["missing"])
        check({"glossary", "data-model", "test-spec", "changelog"} <= missing, f"gap report lists glossary, data-model, test-spec, changelog ({sorted(missing)})")

        _, job = api.call("POST", f"{base}/sync", owner, {})
        job = wait_for_job(api, owner, pid, job)
        check(job["state"] == "done" and job["result"]["added"] == 0 and job["result"]["unchanged"] == 7, "import already synced the 7 sample documents")
        _, found = api.call("GET", f"{base}/search?q=REQ-104", tokens["viewer"])
        check(found["results"][0]["doc_id"] == "REQ-104", "search?q=REQ-104 puts REQ-104 first")

        status, settings = api.call("PATCH", f"{base}/settings", owner, {"require_human_approval": True})
        check(status == 200 and settings["require_human_approval"] is True, "owner turns on required human approval")
        _, task = api.call("POST", f"{base}/tasks", tokens["dev"], {"title": "Document the aardvark protocol"})
        guide = ("---\nid: GUIDE-100\ntype: guide\ntitle: Aardvark protocol\nstatus: draft\nowner: team\nversion: 1\n---\n"
                 "# Aardvark protocol\n\nThe aardvark protocol is described here.\n")
        status, proposal = api.call("POST", f"{base}/proposals", agent_token,
                                    {"path": "docs/guides/GUIDE-100.md", "content": guide, "task_id": task["id"], "rationale": "e2e", "model": "e2e-model"})
        check(status == 200 and proposal["state"] == "pending", "agent proposal is pending")
        approve = f"{base}/proposals/{proposal['id']}/approve"
        check(api.call("POST", approve, tokens["viewer"], {})[0] == 403, "a viewer approving gets 403")
        check(api.call("GET", f"/api/projects/{pid}/docs", tokens["outsider"])[0] == 403, "a member of `other` reading `sample` gets 403")
        check(api.call("POST", approve, agent_token, {})[0] == 403, "an agent token approving gets 403")

        status, approved = api.call("POST", approve, tokens["reviewer"], {})
        check(status == 200, "reviewer approves")
        branch = approved["branch"]
        git = LocalGit(repo)
        check(branch == f"prodox/{proposal['id']}" and branch in git.branches(), f"branch {branch} exists in the repository")
        git._run("merge", "-q", "--ff-only", branch)
        _, job = api.call("POST", f"{base}/sync", owner, {})
        wait_for_job(api, owner, pid, job)
        _, merged = api.call("GET", f"{base}/docs/GUIDE-100", tokens["viewer"])
        check(merged["status"] == "approved" and merged["source"] == "git", "after git merge + sync the doc is approved from Git")

        api.call("PATCH", f"{base}/settings", owner, {"require_human_approval": False})
        guide2 = ("---\nid: GUIDE-101\ntype: guide\ntitle: Pangolin rollout\nstatus: draft\nowner: team\nversion: 1\n---\n"
                  "# Pangolin rollout\n\nRoll the pangolin service out one region at a time and watch the error budget.\n")
        status, auto = api.call("POST", f"{base}/proposals", agent_token,
                                {"path": "docs/guides/GUIDE-101.md", "content": guide2, "task_id": task["id"], "rationale": "e2e", "model": "e2e-model"})
        check(status == 200 and auto["state"] == "approved" and auto["branch"] in git.branches(),
              "with approval not required an agent proposal is approved straight onto its Git branch")

        charge = (repo / "src/billing/charge.py").read_text(encoding="utf-8")
        commit(repo, "src/billing/charge.py", charge.replace("return True\n\n\ndef refund", "return invoice.amount_cents > 0\n\n\ndef refund"), "change charge")
        _, job = api.call("POST", f"{base}/sync", owner, {})
        wait_for_job(api, owner, pid, job)
        _, req = api.call("GET", f"{base}/docs/REQ-104", tokens["viewer"])
        _, tasks = api.call("GET", f"{base}/tasks", tokens["viewer"])
        check(req["stale"] is True and any(t["title"] == "Update REQ-104 for change in src/billing/charge.py" for t in tasks),
              "editing `charge` marks REQ-104 stale and opens a fix task")

        queries = ["REQ-104", "retry failed charges", "idempotency key", "stuck payment", "invoice api endpoints", "cart price"]
        timings = []
        for i in range(200):
            started = time.perf_counter()
            status, _ = api.call("GET", f"{base}/search?q={queries[i % len(queries)].replace(' ', '+')}", tokens["viewer"])
            timings.append((time.perf_counter() - started) * 1000)
            if status != 200:
                raise SystemExit(f"E2E FAIL: search returned {status}")
        p95 = statistics.quantiles(timings, n=20)[18]
        check(p95 < 300, f"200 searches: p95 {p95:.1f} ms < 300 ms")
        print("E2E OK")
    finally:
        server.terminate()
        try:
            server.wait(timeout=10)
        except subprocess.TimeoutExpired:
            server.kill()
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
