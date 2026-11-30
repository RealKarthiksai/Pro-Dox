"""LLM providers behind one tiny interface. Local Ollama is the free default; paid APIs only when named."""
from __future__ import annotations

import json
import logging
import threading
import time
import urllib.error
import urllib.request
from typing import Any, Protocol

from .config import Settings

log = logging.getLogger("prodox.providers")

CHAT_TIMEOUT = 120.0
PROBE_TIMEOUT = 1.0
_PROBE_TTL = 30.0


class LLM(Protocol):
    name: str

    def complete(self, system: str, user: str, model: str) -> str: ...


def http_json(url: str, payload: dict[str, Any] | None = None, timeout: float = CHAT_TIMEOUT,
              headers: dict[str, str] | None = None) -> dict[str, Any]:
    """GET (no payload) or POST JSON; raises OSError/ValueError on network or parse failure."""
    if not url.startswith(("http://", "https://")):
        raise ValueError("provider URL must be http(s)")
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json", **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310 - scheme checked above
        return json.loads(resp.read().decode("utf-8"))


class OllamaLLM:
    name = "ollama"

    def __init__(self, url: str):
        self._url = url.rstrip("/")

    def complete(self, system: str, user: str, model: str) -> str:
        body = {"model": model, "stream": False, "think": False,
                "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]}
        return http_json(f"{self._url}/api/chat", body)["message"]["content"]


class OpenAICompatLLM:
    """Any OpenAI-style server: LM Studio, llama.cpp, vLLM, OpenAI."""

    name = "openai"

    def __init__(self, base: str, key: str | None):
        self._base = base.rstrip("/")
        self._headers = {"Authorization": f"Bearer {key}"} if key else {}

    def complete(self, system: str, user: str, model: str) -> str:
        body = {"model": model, "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]}
        return http_json(f"{self._base}/chat/completions", body, headers=self._headers)["choices"][0]["message"]["content"]


class AnthropicLLM:
    name = "anthropic"

    def __init__(self, api_key: str):
        from anthropic import Anthropic  # lazy: the SDK is only needed when this provider is selected

        self._client = Anthropic(api_key=api_key)

    def complete(self, system: str, user: str, model: str) -> str:
        resp = self._client.messages.create(
            model=model, max_tokens=1024, system=system, messages=[{"role": "user", "content": user}]
        )
        return "".join(block.text for block in resp.content if block.type == "text")


_probe_cache: dict[tuple[str, str], tuple[float, bool]] = {}
_probe_lock = threading.Lock()


def ollama_has_model(url: str, model: str) -> bool:
    """True when Ollama answers and lists `model` (with or without `:latest`). Cached for 30 s."""
    key = (url, model)
    now = time.monotonic()
    with _probe_lock:
        hit = _probe_cache.get(key)
        if hit and now - hit[0] < _PROBE_TTL:
            return hit[1]
    try:
        tags = http_json(f"{url.rstrip('/')}/api/tags", timeout=PROBE_TIMEOUT)
        wanted = {model, f"{model}:latest"} if ":" not in model else {model}
        found = any(m.get("name") in wanted or m.get("model") in wanted for m in tags.get("models", []))
    except (OSError, ValueError):
        found = False
    with _probe_lock:
        _probe_cache[key] = (now, found)
    return found


def get_llm(settings: Settings) -> LLM | None:
    """None means extractive answers. `auto` never returns a paid provider."""
    provider = settings.llm_provider
    if provider == "ollama":
        return OllamaLLM(settings.ollama_url)
    if provider == "auto":
        return OllamaLLM(settings.ollama_url) if ollama_has_model(settings.ollama_url, settings.answer_model) else None
    if provider == "openai":
        if not settings.openai_base_url:
            log.warning("PRODOX_LLM_PROVIDER=openai needs PRODOX_OPENAI_BASE_URL; using extractive answers")
            return None
        return OpenAICompatLLM(settings.openai_base_url, settings.openai_api_key)
    if provider == "anthropic":
        if not settings.anthropic_key:
            log.warning("PRODOX_LLM_PROVIDER=anthropic needs ANTHROPIC_API_KEY; using extractive answers")
            return None
        return AnthropicLLM(settings.anthropic_key)
    return None
