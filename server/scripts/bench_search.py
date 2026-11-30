"""Search latency on the eval corpus plus filler guides (default 1000): prints p50/p95/p99 and the sync time.

Run from `server/`:  uv run python scripts/bench_search.py [--docs 1000] [--queries 300]
"""
from __future__ import annotations

import argparse
import random
import shutil
import statistics
import tempfile
import time
from pathlib import Path

from eval_corpus import PAD_WORDS, seed_corpus

from prodox import auth, db, search
from prodox.config import Settings


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--docs", type=int, default=1000, help="filler guides added to the 150 eval docs")
    parser.add_argument("--queries", type=int, default=300)
    args = parser.parse_args()
    rng = random.Random(5)
    work = Path(tempfile.mkdtemp(prefix="prodox-bench-"))
    try:
        settings = Settings(data_dir=work / "data")
        started = time.perf_counter()
        token, pid = seed_corpus(settings, "bench", "bench@example.com", "docs", pad_docs=args.docs)
        print(f"seed and sync of {150 + args.docs} docs: {time.perf_counter() - started:.1f}s")
        conn = db.connect(settings)
        ctx = auth.resolve_ctx(conn, auth.authenticate(conn, token), pid)
        db.set_tenant(conn, ctx.org_id, ctx.project_id)
        search.search(conn, ctx, "warm up", "main")  # first call loads the index
        timings = []
        for _ in range(args.queries):
            q = " ".join(rng.choices(PAD_WORDS, k=rng.randint(1, 4)))
            started = time.perf_counter()
            search.search(conn, ctx, q, "main", 8)
            timings.append((time.perf_counter() - started) * 1000)
        q = statistics.quantiles(timings, n=100)
        print(f"{args.queries} queries over {150 + args.docs} docs: p50 {q[49]:.1f} ms, p95 {q[94]:.1f} ms, p99 {q[98]:.1f} ms")
        conn.close()
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
