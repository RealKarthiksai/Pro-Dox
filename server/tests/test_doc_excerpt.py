"""Doc cards show a real excerpt from the file text, and opening a GitHub repo makes no generated docs."""
from __future__ import annotations

from prodox.docs import _excerpt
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


def test_open_repo_has_excerpts_and_no_generated_docs(gh) -> None:  # noqa: F811
    _s, client, _state, _root = gh
    h = _signin(client)
    pid = client.post("/api/github/repos/octo/hello-docs/open", headers=h).json()["project_id"]
    docs = client.get(f"/api/projects/{pid}/docs", headers=h).json()
    assert docs and all(d["source"] != "generated" for d in docs)
    readme = next(d for d in docs if d["path"] == "README.md")
    assert readme["excerpt"] and readme["words"] > 0 and "body" not in readme
