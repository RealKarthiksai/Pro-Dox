"""T3-05: at least 95% of answer sentences trace to the document they cite."""
from __future__ import annotations

import dataclasses
import os
import re

import pytest
from eval_support import eval_env, open_conn  # noqa: F401  (eval_env is a fixture)
from eval_corpus import load_jsonl  # noqa: E402

from prodox import ai, db, search
from prodox.config import Settings
from prodox.providers import ollama_has_model

CITED = re.compile(r"(.+?)\s\[(\d+)\](?=\s|$)")
MIN_SUPPORTED = 0.95
MAX_UNANSWERED = 0.10


def _norm(text: str) -> str:
    return " ".join(text.lower().split())


def _supported(sentence: str, body: str) -> bool:
    if _norm(sentence) in _norm(body):
        return True
    tokens = search.tokenize(sentence)
    body_tokens = set(search.tokenize(body))
    return bool(tokens) and sum(t in body_tokens for t in tokens) / len(tokens) >= 0.6


def measure(settings, token, pid, questions) -> dict[str, float]:
    conn, ctx = open_conn(settings, token, pid)
    try:
        bodies = {r["doc_id"]: r["body"] for r in db.rows(conn, "SELECT doc_id, body FROM t_docs WHERE branch = 'main'")}
        sentences = supported = unanswered = 0
        for q in questions:
            result = ai.answer(conn, ctx, q)
            numbering = {c["n"]: c["doc_id"] for c in result["citations"]}
            pairs = CITED.findall(result["answer"])
            if not pairs:
                unanswered += 1
                continue
            for sentence, n in pairs:
                sentences += 1
                doc_id = numbering.get(int(n))
                supported += bool(doc_id) and _supported(sentence.strip(), bodies.get(doc_id, ""))
    finally:
        conn.close()
    return {"sentences": sentences, "supported": supported, "unanswered": unanswered / len(questions),
            "support_rate": supported / sentences if sentences else 0.0}


def test_extractive_answers_trace_to_cited_docs(eval_env):  # noqa: F811
    m = measure(eval_env.settings, eval_env.token, eval_env.pid, [g["q"] for g in load_jsonl("golden.jsonl")])
    print(f"\nextractive: {m}")
    assert m["support_rate"] >= MIN_SUPPORTED, m
    assert m["unanswered"] <= MAX_UNANSWERED, m


def _check_llm_answers(eval_env, settings) -> None:
    m = measure(settings, eval_env.token, eval_env.pid, [g["q"] for g in load_jsonl("golden.jsonl")[::7][:30]])
    print(f"\nllm ({settings.llm_provider}): {m}")
    assert m["support_rate"] >= MIN_SUPPORTED, m
    assert m["unanswered"] <= MAX_UNANSWERED, m


@pytest.mark.skipif(not os.environ.get("ANTHROPIC_API_KEY"), reason="needs ANTHROPIC_API_KEY")
def test_llm_answers_trace_to_cited_docs(eval_env):  # noqa: F811
    settings = dataclasses.replace(
        eval_env.settings, llm_provider="anthropic", anthropic_key=os.environ["ANTHROPIC_API_KEY"],
        answer_model=os.environ.get("PRODOX_ANSWER_MODEL", "claude-opus-5-5"))
    _check_llm_answers(eval_env, settings)


_OLLAMA = Settings.from_env()


@pytest.mark.skipif(not ollama_has_model(_OLLAMA.ollama_url, _OLLAMA.answer_model), reason="needs Ollama with the answer model")
def test_ollama_answers_trace_to_cited_docs(eval_env):  # noqa: F811
    settings = dataclasses.replace(
        eval_env.settings, llm_provider="ollama", ollama_url=_OLLAMA.ollama_url, answer_model=_OLLAMA.answer_model)
    _check_llm_answers(eval_env, settings)
