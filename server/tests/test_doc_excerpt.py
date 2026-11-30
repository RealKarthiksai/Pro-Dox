"""Doc cards show a real excerpt from the file text, and opening a GitHub repo makes no generated docs."""
from __future__ import annotations

import pytest

from prodox import db, docs as docs_module
from prodox.docs import _excerpt
from conftest import World
from test_github import _signin, gh  # noqa: F401  (the repo fixture)


def test_excerpt_skips_badges_headings_and_code() -> None:
    body = (
        "# Hello docs\n\n"
        "[![CI](https://x/badge.svg)](https://x)\n"
        "![logo](logo.png)\n"
        "<!-- comment -->\n\n"
        "```\nnot this\n```\n\n"
        "| a | b |\n\n"
        "Welcome to **Hello** docs. See the [setup guide](setup.md) and `make start`.\n"
        "Second line.\n\n"
        "Another paragraph.\n"
    )
    assert _excerpt(body) == "Welcome to Hello docs. See the setup guide and make start. Second line."


def test_excerpt_empty_for_code_only_and_cut_at_word() -> None:
    assert _excerpt("# T\n\n```py\nprint(1)\n```\n") == ""
    assert _excerpt("word " * 100, limit=30) == "word word word word word word..."


def test_open_repo_has_excerpts_and_no_generated_docs(gh, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: F811
    _s, client, _state, _root = gh
    h = _signin(client)
    pid = client.post("/api/github/repos/octo/hello-docs/open", headers=h).json()["project_id"]
    docs = client.get(f"/api/projects/{pid}/docs", headers=h).json()
    assert docs and all(d["source"] != "generated" for d in docs)
    readme = next(d for d in docs if d["path"] == "README.md")
    assert readme["excerpt"] and readme["words"] > 0 and "body" not in readme

    # A second listing reuses the summaries instead of re-reading bodies.
    monkeypatch.setattr(docs_module, "_excerpt", lambda *_a, **_k: pytest.fail("excerpt rebuilt"))
    assert client.get(f"/api/projects/{pid}/docs", headers=h).json() == docs


def test_excerpt_keeps_underscores_of_identifiers_and_code_but_strips_emphasis() -> None:
    assert _excerpt("Call _carefully_ with my_var, __init__ and _private plus `some_name`.") == (
        "Call carefully with my_var, __init__ and _private plus some_name.")
    assert _excerpt("_Run `__init__` first_, then **`_x_`** and `*args` __Very soon__.") == (
        "Run __init__ first, then _x_ and *args Very soon.")


def test_write_between_listing_and_body_read_does_not_leak_across_tenants(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    """A body that changed after the listing must not be cached under the listed hash, nor served to another project."""
    docs_module._summaries.clear()
    conn, ctx = world.conn("alice", "sample")
    raw = db.connect(world.settings)

    def pick(pid: str) -> str:
        row = db.one(raw, "SELECT doc_id FROM docs WHERE project_id = ? AND branch = 'main' AND tombstoned = 0 LIMIT 1", (pid,))
        assert row
        return row["doc_id"]

    def put(pid: str, doc_id: str, body: str, body_hash: str) -> None:
        raw.execute("UPDATE docs SET body = ?, body_hash = ? WHERE project_id = ? AND doc_id = ?", (body, body_hash, pid, doc_id))

    def other_excerpt() -> str:
        rows = world.client.get(world.url("/docs", "other"), headers=world.h("alice")).json()
        return next(d["excerpt"] for d in rows if d["doc_id"] == theirs)

    mine, theirs = pick(world.sample), pick(world.other)
    put(world.sample, mine, "Public text.", "shared-hash")
    put(world.other, theirs, "Public text.", "shared-hash")
    real_rows = db.rows

    def racing_rows(c, sql, args=()):  # the write lands right before the bodies are read
        if "body FROM t_docs" in sql:
            put(world.sample, mine, "TOP SECRET plan.", "new-hash")
        return real_rows(c, sql, args)

    monkeypatch.setattr(db, "rows", racing_rows)
    docs_module.list_docs(conn, ctx)
    monkeypatch.setattr(db, "rows", real_rows)

    assert not any("shared-hash" in key and "SECRET" in value[0] for key, value in docs_module._summaries.items())
    assert other_excerpt() == "Public text."
    # Even an equal hash is never shared between projects.
    put(world.other, theirs, "Other body.", "new-hash")
    assert other_excerpt() == "Other body."


def test_missing_body_row_is_not_cached(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    docs_module._summaries.clear()
    conn, ctx = world.conn("alice", "sample")
    real_rows = db.rows
    monkeypatch.setattr(db, "rows", lambda c, sql, args=(): [] if "body FROM t_docs" in sql else real_rows(c, sql, args))
    listed = docs_module.list_docs(conn, ctx)
    assert listed and all(d["excerpt"] == "" and d["words"] == 0 for d in listed)
    assert not docs_module._summaries
