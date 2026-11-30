"""LLM provider selection and the Ollama embedder, against a stub HTTP server (no network, no model)."""
from __future__ import annotations

import json
import socket
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Iterator

import numpy as np
import pytest

from prodox import providers, search
from prodox.config import Settings
from prodox.providers import AnthropicLLM, OllamaLLM, OpenAICompatLLM, get_llm, ollama_has_model


class _Stub(BaseHTTPRequestHandler):
    models = [{"name": "qwen3:4b"}]
    seen: list[dict] = []

    def log_message(self, *args) -> None:  # keep test output quiet
        pass

    def _send(self, payload: dict) -> None:
        body = json.dumps(payload).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        self._send({"models": self.models}) if self.path == "/api/tags" else self.send_error(404)

    def do_POST(self) -> None:
        req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.seen.append({"path": self.path, "body": req, "auth": self.headers.get("Authorization")})
        if self.path == "/api/chat":
            self._send({"message": {"role": "assistant", "content": "ollama says hi [1]"}})
        elif self.path == "/chat/completions":
            self._send({"choices": [{"message": {"role": "assistant", "content": "openai says hi [1]"}}]})
        elif self.path == "/api/embed":
            self._send({"embeddings": [[3.0, 4.0, 0.0]] * len(req["input"])})
        else:
            self.send_error(404)


@pytest.fixture
def stub() -> Iterator[str]:
    _Stub.seen = []
    _Stub.models = [{"name": "qwen3:4b"}]
    server = HTTPServer(("127.0.0.1", 0), _Stub)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_port}"
    server.shutdown()
    server.server_close()


@pytest.fixture(autouse=True)
def _fresh_probe_cache() -> None:
    providers._probe_cache.clear()


def _unused_url() -> str:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return f"http://127.0.0.1:{s.getsockname()[1]}"


def test_auto_picks_ollama_when_model_present(stub: str) -> None:
    llm = get_llm(Settings(llm_provider="auto", ollama_url=stub))
    assert isinstance(llm, OllamaLLM)
    assert llm.complete("sys", "question", "qwen3:4b") == "ollama says hi [1]"
    sent = _Stub.seen[-1]["body"]
    assert sent["stream"] is False and sent["think"] is False and sent["model"] == "qwen3:4b"
    assert [m["role"] for m in sent["messages"]] == ["system", "user"]


def test_auto_matches_latest_tag_and_missing_model(stub: str) -> None:
    _Stub.models = [{"name": "tinyllama:latest"}]
    assert ollama_has_model(stub, "tinyllama") is True
    assert ollama_has_model(stub, "qwen3:4b") is False
    assert get_llm(Settings(llm_provider="auto", ollama_url=stub)) is None


def test_auto_is_extractive_when_ollama_unreachable() -> None:
    assert get_llm(Settings(llm_provider="auto", ollama_url=_unused_url())) is None


def test_default_provider_is_none_so_nothing_is_downloaded_or_called(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("PRODOX_LLM_PROVIDER", raising=False)
    settings = Settings.from_env()
    assert settings.llm_provider == "none" and get_llm(settings) is None


def test_stray_anthropic_key_never_enables_paid_calls(stub: str) -> None:
    for provider in ("auto", "none"):
        llm = get_llm(Settings(llm_provider=provider, ollama_url=stub, anthropic_key="sk-ant-" + "x" * 30))
        assert not isinstance(llm, AnthropicLLM)
    assert get_llm(Settings(llm_provider="anthropic")) is None  # selected but no key: extractive, not a crash


def test_openai_compatible_parses_choices(stub: str) -> None:
    llm = get_llm(Settings(llm_provider="openai", openai_base_url=stub + "/", openai_api_key="k1"))
    assert isinstance(llm, OpenAICompatLLM)
    assert llm.complete("sys", "q", "m") == "openai says hi [1]"
    assert _Stub.seen[-1]["auth"] == "Bearer k1"
    assert get_llm(Settings(llm_provider="openai")) is None


class _Flaky:
    """Stands in for an Ollama embedder that stops answering after the index was built."""

    def __init__(self) -> None:
        self._hash = search.HashEmbedder()
        self.name, self.dim, self.min_score = self._hash.name, self._hash.dim, self._hash.min_score
        self.down = False

    def embed(self, texts: list[str]) -> np.ndarray:
        if self.down:
            raise OSError("ollama went away")
        return self._hash.embed(texts)


def test_embedder_failing_mid_run_falls_back_instead_of_breaking_search_and_indexing(world, monkeypatch: pytest.MonkeyPatch) -> None:
    flaky = _Flaky()
    monkeypatch.setitem(search._embedders, "flaky", flaky)
    monkeypatch.setattr(world.settings, "embedder", "flaky")
    conn, ctx = world.conn("alice")
    try:
        flaky.down = True
        hits = search.search(conn, ctx, "transiently recover")  # query embedding fails: BM25 still answers
        assert any(h["doc_id"] == "REQ-105" for h in hits)
        assert search._embedders["flaky"] is flaky  # a query failure does not demote
        assert search.write_chunks(conn, ctx.org_id, ctx.project_id, "main", "ZZ-1", "Zed", "# Zed\n\nA fresh quokka paragraph.\n") == 1
        assert isinstance(search._embedders["flaky"], search.HashEmbedder) and search._embedders["flaky"] is not flaky
    finally:
        conn.close()


def test_ollama_embedder_normalises_batches_and_falls_back(stub: str, monkeypatch: pytest.MonkeyPatch) -> None:
    emb = search.OllamaEmbedder(stub, "embeddinggemma")
    assert emb.name == "ollama:embeddinggemma" and emb.dim == 3
    out = emb.embed(["t"] * 130)
    assert out.shape == (130, 3) and np.allclose(np.linalg.norm(out, axis=1), 1.0) and np.allclose(out[0], [0.6, 0.8, 0.0])
    assert [len(r["body"]["input"]) for r in _Stub.seen if r["path"] == "/api/embed"][-3:] == [64, 64, 2]

    monkeypatch.setenv("PRODOX_OLLAMA_URL", _unused_url())
    search._embedders.pop("ollama", None)
    try:
        assert isinstance(search.get_embedder("ollama"), search.HashEmbedder)
    finally:
        search._embedders.pop("ollama", None)
