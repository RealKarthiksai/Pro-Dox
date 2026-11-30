"""T2-02: zero foreign results in 10,000 queries across three tenants, directly and over HTTP."""
from __future__ import annotations

import random
import re

import pytest
from eval_support import eval_settings, open_conn
from eval_corpus import build_docs, load_jsonl, seed_corpus  # noqa: E402
from fastapi.testclient import TestClient

from prodox import search
from prodox.api import create_app

LOCAL = "http://127.0.0.1"  # the API only answers to local Host headers

TENANTS = {  # name -> (org, project, id offset, canary)
    "A": ("acme", "eval", 0, "wrencanary"),
    "B": ("acme", "eval2", 5000, "kestrelcanary"),
    "C": ("zeta", "zeval", 6000, "ospreycanary"),
}


@pytest.fixture(scope="module")
def tenants(tmp_path_factory):
    settings = eval_settings(tmp_path_factory.mktemp("iso") / "data")
    seeded: dict[str, dict] = {}
    org_tokens: dict[str, str] = {}
    for name, (org, project, offset, canary) in TENANTS.items():
        token, pid = seed_corpus(settings, org, f"owner@{org}.example", project, offset, canary, existing_token=org_tokens.get(org))
        org_tokens[org] = token
        seeded[name] = {"token": token, "pid": pid, "ids": {d.id for d in build_docs(offset)}, "canary": canary}
    return settings, seeded


def _query_pool(rng: random.Random) -> list[str]:
    corpus_words = sorted({w for d in build_docs() for w in re.findall(r"[a-z]{4,}", d.body.lower())})
    every_id = [d.id for _, _, offset, _ in TENANTS.values() for d in build_docs(offset)]
    canaries = [canary for *_, canary in TENANTS.values()]
    return rng.sample(corpus_words, 300) + every_id + canaries + [g["q"] for g in load_jsonl("golden.jsonl")]


def _assert_clean(who: str, mine: dict, others: list[dict], hits: list[dict], query: str) -> None:
    foreign_canaries = [o["canary"] for o in others]
    for hit in hits:
        assert hit["doc_id"] in mine["ids"], f"{who} got foreign doc {hit['doc_id']} for query {query!r}"
        text = f"{hit['title']} {hit['snippet']}".lower()
        assert not any(c in text for c in foreign_canaries), f"{who} saw a foreign canary for query {query!r}: {hit}"


def test_ten_thousand_queries_never_cross_tenants(tenants):
    settings, seeded = tenants
    rng = random.Random(11)
    pool = _query_pool(rng)
    names = list(seeded)
    conns = {n: open_conn(settings, seeded[n]["token"], seeded[n]["pid"]) for n in names}
    try:
        for i in range(10_000):
            who = names[i % 3]
            query = " ".join(rng.choices(pool, k=rng.randint(1, 4)))
            conn, ctx = conns[who]
            hits = search.search(conn, ctx, query, "main", 10, include_drafts=True, include_history=True)
            _assert_clean(who, seeded[who], [seeded[n] for n in names if n != who], hits, query)
    finally:
        for conn, _ in conns.values():
            conn.close()


def test_http_search_and_ask_never_cross_tenants(tenants):
    settings, seeded = tenants
    client = TestClient(create_app(settings), base_url=LOCAL)
    rng = random.Random(12)
    pool = _query_pool(rng)
    names = list(seeded)
    for i in range(600):
        who = names[i % 3]
        mine, others = seeded[who], [seeded[n] for n in names if n != who]
        headers = {"Authorization": f"Bearer {mine['token']}"}
        base = f"/api/projects/{mine['pid']}"
        query = " ".join(rng.choices(pool, k=rng.randint(1, 4)))
        if i < 500:
            r = client.get(f"{base}/search", params={"q": query, "k": 10, "include_drafts": True, "include_history": True}, headers=headers)
            assert r.status_code == 200, r.text
            _assert_clean(who, mine, others, r.json()["results"], query)
        else:
            r = client.post(f"{base}/ask", json={"question": query}, headers=headers)
            assert r.status_code == 200, r.text
            body = r.json()
            assert all(c["doc_id"] in mine["ids"] for c in body["citations"]), f"{who} cited a foreign doc for {query!r}"
            assert not any(o["canary"] in body["answer"].lower() for o in others), f"{who} answer leaked a canary for {query!r}"
