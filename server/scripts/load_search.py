"""T2-04 load gate: open-loop HTTP search load against a real server process.

Run from `server/`:  uv run python scripts/load_search.py [--rps 50 --seconds 60 --workers 32 --pad-docs 1000 --p95-ms 300]

Latency is measured from each request's scheduled send time, so a saturated server cannot hide queueing delay
(no coordinated omission). Exits 1 when p95 >= threshold, any request fails, or throughput is under 95% of target.
"""
from __future__ import annotations

import argparse
import http.client
import os
import queue
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import quote

from eval_corpus import load_jsonl, seed_corpus

from prodox.config import Settings

WARMUP_CALLS = 50
HEALTH_TIMEOUT_S = 30.0


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_healthy(port: int, proc: subprocess.Popen) -> None:
    deadline = time.monotonic() + HEALTH_TIMEOUT_S
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f"server exited early with code {proc.returncode}")
        try:
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
            conn.request("GET", "/api/health")
            if conn.getresponse().status == 200:
                return
        except OSError:
            time.sleep(0.25)
    raise RuntimeError("server did not become healthy in time")


def worker(port: int, headers: dict[str, str], jobs: "queue.Queue[tuple[float, str] | None]",
           latencies: list[float], errors: list[str]) -> None:
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
    while (job := jobs.get()) is not None:
        scheduled, path = job
        if (delay := scheduled - time.perf_counter()) > 0:
            time.sleep(delay)
        try:
            conn.request("GET", path, headers=headers)
            resp = conn.getresponse()
            resp.read()
            if resp.status != 200:
                errors.append(f"HTTP {resp.status}")
            else:
                latencies.append((time.perf_counter() - scheduled) * 1000)
        except (OSError, http.client.HTTPException) as exc:
            errors.append(type(exc).__name__)
            conn.close()
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
    conn.close()


def percentile(sorted_values: list[float], p: float) -> float:
    return sorted_values[min(len(sorted_values) - 1, int(p * len(sorted_values)))]


def run_load(port: int, token: str, pid: str, rps: int, seconds: int, workers: int) -> tuple[int, list[float], list[str], float]:
    questions = [g["q"] for g in load_jsonl("golden.jsonl")]
    headers = {"Authorization": f"Bearer {token}"}

    def path(i: int) -> str:
        return f"/api/projects/{pid}/search?q={quote(questions[i % len(questions)])}&k=8"

    warm = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
    for i in range(WARMUP_CALLS):
        warm.request("GET", path(i), headers=headers)
        warm.getresponse().read()
    warm.close()

    total = rps * seconds
    jobs: queue.Queue[tuple[float, str] | None] = queue.Queue()
    start = time.perf_counter() + 0.5
    for i in range(total):
        jobs.put((start + i / rps, path(i)))
    for _ in range(workers):
        jobs.put(None)
    latencies: list[float] = []
    errors: list[str] = []
    threads = [threading.Thread(target=worker, args=(port, headers, jobs, latencies, errors)) for _ in range(workers)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return total, latencies, errors, time.perf_counter() - start


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--rps", type=int, default=50)
    parser.add_argument("--seconds", type=int, default=60)
    parser.add_argument("--workers", type=int, default=32)
    parser.add_argument("--pad-docs", type=int, default=1000)
    parser.add_argument("--p95-ms", type=float, default=300.0)
    args = parser.parse_args()

    work = Path(tempfile.mkdtemp(prefix="prodox-load-"))
    proc: subprocess.Popen | None = None
    try:
        data_dir = work / "data"
        token, pid = seed_corpus(Settings(data_dir=data_dir, inline_jobs=True), "load", "owner@load.example", "eval", pad_docs=args.pad_docs)
        port = free_port()
        env = {**os.environ, "PRODOX_DATA_DIR": str(data_dir), "PRODOX_RATE_RPS": "10000", "PRODOX_RATE_BURST": "10000"}
        proc = subprocess.Popen([sys.executable, "-m", "prodox", "serve", "--port", str(port)], env=env,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        wait_healthy(port, proc)
        total, latencies, errors, elapsed = run_load(port, token, pid, args.rps, args.seconds, args.workers)
    finally:
        if proc is not None:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
        shutil.rmtree(work, ignore_errors=True)

    if not latencies:
        print(f"no successful requests; errors={len(errors)} {sorted(set(errors))}")
        return 1
    latencies.sort()
    p50, p95, p99 = (percentile(latencies, p) for p in (0.50, 0.95, 0.99))
    achieved = len(latencies) / elapsed
    print("sent ok errors achieved_rps p50_ms p95_ms p99_ms")
    print(f"{total} {len(latencies)} {len(errors)} {achieved:.1f} {p50:.1f} {p95:.1f} {p99:.1f}")
    failed = [msg for ok, msg in ((p95 < args.p95_ms, f"p95 {p95:.1f} ms >= {args.p95_ms} ms"),
                                  (not errors, f"{len(errors)} errors: {sorted(set(errors))}"),
                                  (achieved >= 0.95 * args.rps, f"achieved {achieved:.1f} rps < 95% of {args.rps}")) if not ok]
    for msg in failed:
        print(f"FAIL: {msg}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
