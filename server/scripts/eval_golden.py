"""Golden-set retrieval quality (T2-01): recall@10 and MRR, overall and per question kind.

Run from `server/`:  uv run python scripts/eval_golden.py [--write-baseline]
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
import tempfile
from collections import defaultdict
from pathlib import Path
from typing import Any

from eval_corpus import CORPUS_DIR, load_jsonl, seed_corpus

from prodox import auth, db, search
from prodox.config import Settings

BASELINE = CORPUS_DIR / "baseline.json"
K = 10


def _summary(ranks: list[int | None]) -> dict[str, float]:
    n = len(ranks)
    return {"n": n, "recall_at_10": round(sum(r is not None for r in ranks) / n, 4),
            "mrr": round(sum(1 / r for r in ranks if r) / n, 4)}


def run(settings: Settings, token: str, pid: str) -> dict[str, Any]:
    """`rank` is the 1-based position of the first relevant doc in the top 10, or None."""
    conn = db.connect(settings)
    try:
        ctx = auth.resolve_ctx(conn, auth.authenticate(conn, token), pid)
        db.set_tenant(conn, ctx.org_id, ctx.project_id)
        by_kind: dict[str, list[int | None]] = defaultdict(list)
        for g in load_jsonl("golden.jsonl"):
            ids = [r["doc_id"] for r in search.search(conn, ctx, g["q"], "main", K)]
            by_kind[g["kind"]].append(next((i for i, d in enumerate(ids, start=1) if d in g["relevant"]), None))
    finally:
        conn.close()
    return {"overall": _summary([r for ranks in by_kind.values() for r in ranks]),
            "kinds": {kind: _summary(ranks) for kind, ranks in sorted(by_kind.items())}}


def format_report(report: dict[str, Any]) -> str:
    rows = [("overall", report["overall"]), *report["kinds"].items()]
    return "\n".join(f"{name:<11} n={m['n']:<4} recall@10={m['recall_at_10']:.3f} mrr={m['mrr']:.3f}" for name, m in rows)


def threshold_failures(report: dict[str, Any], baseline: dict[str, Any] | None) -> list[str]:
    """T2-01: recall@10 >= 0.90, MRR >= 0.70, and no more than 0.02 below the stored baseline."""
    overall = report["overall"]
    failures = [f"{name} {overall[key]:.3f} < {floor}" for name, key, floor in (("recall@10", "recall_at_10", 0.90), ("mrr", "mrr", 0.70))
                if overall[key] < floor]
    if baseline:
        failures += [f"{key} {overall[key]:.3f} regressed more than 0.02 from baseline {baseline['overall'][key]:.3f}"
                     for key in ("recall_at_10", "mrr") if overall[key] < baseline["overall"][key] - 0.02]
    return failures


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--write-baseline", action="store_true")
    args = parser.parse_args()
    work = Path(tempfile.mkdtemp(prefix="prodox-golden-"))
    try:
        settings = Settings(data_dir=work / "data", inline_jobs=True, rate_rps=10_000, rate_burst=10_000, watch_seconds=0)
        token, pid = seed_corpus(settings, "acme", "owner@acme.example", "eval")
        report = run(settings, token, pid)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    print(format_report(report))
    if args.write_baseline:
        BASELINE.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8", newline="\n")
        print(f"baseline written to {BASELINE}")
    failures = threshold_failures(report, None if args.write_baseline or not BASELINE.is_file() else json.loads(BASELINE.read_text(encoding="utf-8")))
    for msg in failures:
        print(f"FAIL: {msg}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
