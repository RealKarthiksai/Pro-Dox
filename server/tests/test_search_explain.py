"""Search explanations (`why`) and the answer-context route used by the explainer page and the Ask panel."""
from __future__ import annotations

from conftest import World


def _search(world: World, q: str, **params: str) -> list[dict]:
    r = world.client.get(world.url("/search"), params={"q": q, **params}, headers=world.h("victor"))
    assert r.status_code == 200, r.text
    return r.json()["results"]


def test_default_search_has_no_why(world: World) -> None:
    hits = _search(world, "charge")
    assert hits and all("why" not in h for h in hits)


def test_explain_reports_ranks_and_exact_id(world: World) -> None:
    hits = _search(world, "charge", explain="true")
    assert hits
    for h in hits:
        why = h["why"]
        assert set(why) == {"keyword_rank", "meaning_rank", "reranked", "trust_boost", "exact_id"}
        assert all(why[k] is None or isinstance(why[k], int) for k in ("keyword_rank", "meaning_rank"))
        assert isinstance(why["trust_boost"], float) and isinstance(why["reranked"], bool)
    assert any(h["why"]["keyword_rank"] is not None for h in hits)

    exact = _search(world, "REQ-104", explain="true")
    assert exact[0]["doc_id"] == "REQ-104" and exact[0]["why"]["exact_id"] is True


def test_explain_reports_the_vector_rank_of_a_strong_match(world: World) -> None:
    hits = _search(world, "Idempotent charges", explain="true")
    assert any(h["why"]["meaning_rank"] == 1 for h in hits)


def test_explain_does_not_change_results(world: World) -> None:
    plain = _search(world, "charge")
    explained = _search(world, "charge", explain="true")
    assert [{k: v for k, v in h.items() if k != "why"} for h in explained] == plain


def test_answer_context_returns_cited_passages(world: World) -> None:
    r = world.client.get(world.url("/answer-context"), params={"q": "charge"}, headers=world.h("victor"))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["items"] and isinstance(body["items"][0]["heading_path"], list)
    assert [c["n"] for c in body["citations"]] == [i["n"] for i in body["items"]]
