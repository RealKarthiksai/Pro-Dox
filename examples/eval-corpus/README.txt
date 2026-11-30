# Eval corpus

Deterministic 150-doc corpus plus `golden.jsonl` (200 questions) and `decisions.jsonl` (270 ADR cases: single, double, hard negatives).
Regenerate: `cd server; uv run python scripts/eval_corpus.py --write`; verify: `--check`.
Lint: `uv run prodox lint ../examples/eval-corpus`. `baseline.json` is written by `scripts/eval_golden.py --write-baseline`.
Do not edit by hand: the generator is the source of truth.
