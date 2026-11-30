---
id: ADR-004
type: adr
title: Bring your own LLM through MCP; server-side AI opt-in
status: approved
owner: prodox-team
version: 1
topics: [ai, local-first, providers, mcp]
decision: Pro-Dox needs no LLM; answers are extractive with citations and agents bring their own LLM over MCP. Server-side providers (Ollama, OpenAI-compatible, Anthropic) run only when selected by PRODOX_LLM_PROVIDER.
---
# ADR-004: Bring your own LLM through MCP; server-side AI opt-in

Status: accepted (2026-11-29), refined the same day. Plan decisions D-12 (one-command local install) and D-08 (model-agnostic).

## Context
Model-written answers used to need a paid `ANTHROPIC_API_KEY`, and any key present in the environment silently enabled paid calls. A first-time user wants one command to a working install with no cost and no multi-gigabyte download. The people using Pro-Dox already work in an agent tool (Claude Code, Cursor, Antigravity) with its own LLM, and MCP (D-10) is the main agent interface.

## Decision
- No model is downloaded or called by default: `PRODOX_LLM_PROVIDER` defaults to `none`, so answers are extractive with citations and the calling agent writes prose from the cited context. `prodox mcp-config` prints ready-to-paste MCP config for the agent tools.
- Local runtime, when opted in, is Ollama. `PRODOX_LLM_PROVIDER=auto` uses it only when it answers on `PRODOX_OLLAMA_URL` and lists the answer model (`qwen3:4b`, about 2.5 GB); otherwise answers stay extractive with citations. The probe uses a 1 s timeout and is cached for 30 s.
- Providers sit behind `providers.LLM.complete(system, user, model)`: `OllamaLLM`, `OpenAICompatLLM` (LM Studio, llama.cpp, vLLM, OpenAI) and `AnthropicLLM`.
- Paid providers run only when explicitly selected. `auto` never returns one, and `ANTHROPIC_API_KEY` is ignored unless `PRODOX_LLM_PROVIDER=anthropic`.
- The `Settings` dataclass and `Settings.from_env` both default to `none`, so tests stay offline and a fresh setup calls no model.
- Embeddings stay on the deterministic hash embedder (the eval gates are calibrated on it). `PRODOX_EMBEDDER=ollama` opts in to `embeddinggemma` and falls back to hash with a warning when Ollama is unreachable. Chunks embedded by another model are skipped by dense search, so switching needs a re-sync.
- HTTP uses stdlib `urllib` with timeouts (chat 120 s); no new dependency.
- `scripts/setup.*` install tools only after confirmation (or `-Yes`), never pipe a remote script into a shell, and touch Ollama only with `-WithOllama` / `--with-ollama` (printing the official download page on Linux).
- An embedder that stops answering mid-run no longer breaks indexing or search: indexing swaps it for the hash embedder with a warning, and a failed query embedding ranks by BM25 only.

## Consequences
- With no model installed nothing changes for the user: extractive answers with citations.
- A small local model may answer less faithfully than a large hosted one; every answer still carries its numbered citations and the answer-trace eval (`tests/eval_answers.py`) runs against Ollama when a model is present.
- `min_score = 0.5` for the Ollama embedder is unmeasured and must be calibrated before it becomes a default.
