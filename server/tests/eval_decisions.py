"""T6-03: decision-conflict precision and recall >= 0.80 over labelled ADR cases (single and double conflicts, hard negatives)."""
from __future__ import annotations

from eval_support import eval_env  # noqa: F401  (fixture)
from eval_corpus import load_jsonl  # noqa: E402

from prodox import agents


def measure(conn) -> dict:
    tp = fp = expected = 0
    misses: list[str] = []
    for case in load_jsonl("decisions.jsonl"):
        predicted = {c["doc_id"] for c in agents.decision_conflicts(conn, case["fm"], "main")}
        expect = set(case["expect"])
        expected += len(expect)
        tp += len(expect & predicted)
        fp += len(predicted - expect)
        if expect - predicted:
            misses.append(case["case"])
    return {"tp": tp, "fp": fp, "expected": expected, "misses": misses,
            "precision": tp / (tp + fp) if tp + fp else 0.0, "recall": tp / expected}


def test_decision_conflict_precision_and_recall(eval_env):  # noqa: F811
    conn, _ = eval_env.conn()
    try:
        m = measure(conn)
    finally:
        conn.close()
    print(f"\nconflicts: {m['tp']=} {m['fp']=} {m['expected']=} precision={m['precision']:.3f} recall={m['recall']:.3f} misses={m['misses'][:10]}")
    assert m["precision"] >= 0.80, m
    assert m["recall"] >= 0.80, m
