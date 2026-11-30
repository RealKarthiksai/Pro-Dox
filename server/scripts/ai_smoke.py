"""AI answer smoke test: seed the demo into a temp dir and ask one question with the configured provider.

Run from `server/`:  uv run python scripts/ai_smoke.py  ->  prints "AI OK mode=<llm|extractive> provider=<name|none>".
Uses the PRODOX_* AI settings from the environment (default: local Ollama when a model is installed, else extractive).
"""
from __future__ import annotations

import dataclasses
import shutil
import sys
import tempfile
from pathlib import Path

from prodox import ai, auth, db
from prodox.config import Settings
from prodox.demo import seed_demo

QUESTION = "What should I do when a payment is stuck pending?"


def main() -> int:
    data_dir = Path(tempfile.mkdtemp(prefix="prodox-ai-"))
    try:
        settings = dataclasses.replace(Settings.from_env(), data_dir=data_dir, inline_jobs=True)
        seeded = seed_demo(settings)
        conn = db.connect(settings)
        try:
            tok = auth.authenticate(conn, seeded["tokens"]["alice"])
            ctx = auth.resolve_ctx(conn, tok, seeded["projects"]["sample"])
            db.set_tenant(conn, ctx.org_id, ctx.project_id)
            result = ai.answer(conn, ctx, QUESTION)
        finally:
            conn.close()
    finally:
        shutil.rmtree(data_dir, ignore_errors=True)
    if result.get("warning"):
        print(f"  note: {result['warning']}; answered extractively", file=sys.stderr)
    if not result["citations"]:
        print(f"AI FAIL: no citations in the answer: {result['answer'][:200]}")
        return 1
    print(f"  answer: {result['answer'][:200]}")
    print(f"AI OK mode={result['mode']} provider={result.get('provider', 'none')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
