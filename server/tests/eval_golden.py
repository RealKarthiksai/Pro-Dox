"""T2-01: recall@10 >= 0.90, MRR >= 0.70, and no more than 0.02 below the stored baseline."""
from __future__ import annotations

import json

import pytest
from eval_support import eval_env, golden_script  # noqa: F401  (eval_env is a fixture)
from eval_corpus import CORPUS_DIR  # noqa: E402

format_report, run = golden_script.format_report, golden_script.run


@pytest.fixture(scope="module")
def report(eval_env) -> dict:  # noqa: F811
    result = run(eval_env.settings, eval_env.token, eval_env.pid)
    print("\n" + format_report(result))
    return result


def test_recall_at_10(report):
    assert report["overall"]["recall_at_10"] >= 0.90, format_report(report)


def test_mrr(report):
    assert report["overall"]["mrr"] >= 0.70, format_report(report)


def test_no_regression_against_baseline(report):
    baseline = json.loads((CORPUS_DIR / "baseline.json").read_text(encoding="utf-8"))["overall"]
    for metric in ("recall_at_10", "mrr"):
        assert report["overall"][metric] >= baseline[metric] - 0.02, f"{metric} regressed: {report['overall'][metric]} vs baseline {baseline[metric]}"
