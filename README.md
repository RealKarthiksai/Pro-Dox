# Pro-Dox

Git-backed documentation for people and AI agents. Import or scaffold a repo, sync its `docs/` from Git, read it in an Apple-style reader, search it (BM25 + dense, fused), and let agents use it over MCP (context packs, leases, proposals) while the server enforces tenant isolation and five roles. Works offline with no API key and no cost.

This is the local MVP described in `Pro-Dox-Plan.html`. Postgres, Qdrant, Temporal, OpenFGA, WorkOS and Valkey are replaced by small local stand-ins (see `docs/adr/ADR-001-local-stand-ins.md`).

## Quick start
Windows (PowerShell):
```
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
powershell -ExecutionPolicy Bypass -File scripts\start.ps1
```
macOS / Linux:
```
scripts/setup.sh
scripts/start.sh
```
`setup` checks Git, uv and Node (offering `winget` / `brew` installs, never anything silent unless you pass `-Yes` / `-y`), and installs the dependencies. No AI model is downloaded: your agent tool brings its own LLM over MCP (see below); `-WithOllama` / `--with-ollama` opts in to a local model through [Ollama](https://ollama.com) (about 2.5 GB). `start` picks the first free ports (API 8000-8010, reader 3000-3010), seeds the demo org, and creates the demo people alice (owner), rita (reviewer), dave (developer) and victor (viewer); open the printed reader URL and click your name on the "Who are you?" screen. To protect an account, run `uv run prodox set-password <email>` (or use Set password in the account menu): that person then signs in with email and password and leaves the picker. Pasting an access token is still available under Advanced, for admins and agents. Ctrl+C stops everything. `scripts\doctor.py` explains what is missing.

## Run it manually
Requirements: Python 3.12 via [uv](https://docs.astral.sh/uv/), Git, Node 20.9+ (for the reader only).
```
cd server
uv sync
uv run prodox serve --demo        # seeds org "acme", prints tokens for alice (owner), rita (reviewer), dave (developer), victor (viewer) and a demo agent
cd ../web
npm install
npm run dev                       # http://localhost:3000, click your name to sign in
```
The API listens on `127.0.0.1:8000` (`--port` to change it; set `NEXT_PUBLIC_PRODOX_API` for the reader). Data lives in `~/.prodox` (`PRODOX_DATA_DIR` to override).

## AI answers
Pro-Dox needs no LLM. Answers are extractive with `[n]` citations by default, and your agent tool (Claude Code, Cursor, Antigravity, ...) uses its own LLM over MCP. A server-side model is optional; the provider is chosen by `PRODOX_LLM_PROVIDER`:

| Value | Behaviour |
|---|---|
| `none` (server default) | Extractive only; nothing is downloaded or called. |
| `auto` | Ollama when it is running and the answer model is installed, otherwise extractive. Never a paid provider. |
| `ollama` | Always use Ollama at `PRODOX_OLLAMA_URL`; on failure the answer falls back to extractive with a warning. |
| `openai` | Any OpenAI-compatible server (LM Studio, llama.cpp, vLLM, OpenAI) at `PRODOX_OPENAI_BASE_URL`. |
| `anthropic` | Claude, using `ANTHROPIC_API_KEY`. A key in the environment is ignored unless this is selected. |

Other settings: `PRODOX_OLLAMA_URL` (default `http://127.0.0.1:11434`), `PRODOX_ANSWER_MODEL` and `PRODOX_BULK_MODEL` (default `qwen3:4b`), `PRODOX_OPENAI_API_KEY`, `PRODOX_EMBEDDER` (`hash` default, `ollama` with `PRODOX_EMBED_MODEL=embeddinggemma`, or `fastembed` after `uv sync --extra embed`). `PRODOX_RERANKER` picks the local reranker: `heuristic` (default, no download), `cross-encoder` (needs `uv sync --extra embed`; falls back to the heuristic if it cannot load) or `none`. Search results carry the heading path, anchor, parent and child sections, links and a `cite` string, and `GET /search` accepts `type`, `path_prefix`, `owner`, `tags`, `audience`, `language` and `version` filters (comma-separated lists, ANDed across filters); `GET /docs/{id}/outline` returns a doc's headings. To opt in to a local model, install Ollama from <https://ollama.com/download>, run `ollama pull qwen3:4b` and set `PRODOX_LLM_PROVIDER=ollama`. See `docs/adr/ADR-004-local-ai.md`.

## Use your own repo
```
uv run prodox bootstrap --org acme --owner-email you@example.com     # prints the owner token
export PRODOX_TOKEN=<token>
# create a project (API: POST /api/orgs/acme/projects with repo_path), then:
uv run prodox sync --project <id>
uv run prodox import --project <id>     # generates docs (approved by default, unverified when the project requires human approval), a gap report and a review queue
uv run prodox scaffold ./new-repo --profile standard --name "My Product"
```

## Agents (MCP over stdio)
With the demo running (or any project), print ready-to-paste config; it mints an agent token and writes nothing to disk:
```
uv run prodox mcp-config --project <id or name> [--client claude|cursor|antigravity] [--token <existing agent token>]
```
Claude Code gets a `claude mcp add-json prodox '...' --scope user` command (run it from bash/zsh or Git Bash). Cursor and Antigravity get the same `mcpServers` JSON for `~/.cursor/mcp.json` (or `.cursor/mcp.json`) and `~/.gemini/config/mcp_config.json` (path as reported by Antigravity's docs; its MCP panel also has Copy Config File Path). The snippets contain a token, so do not commit them. Under the hood the server runs:
```
PRODOX_TOKEN=<agent token> PRODOX_DATA_DIR=<data dir> PRODOX_PROJECT=<id> uv run prodox mcp
```
Tools: `search_docs` (optional filters `type`, `path_prefix`, `tags`, `audience`, `language`, `version`), `get_doc`, `get_context_pack`, `get_answer_context` (cited, structure-aware context for your own LLM to answer from; cite as `[n]`), `list_decisions`, `propose_change`, `claim_task`, `heartbeat_task`, `release_task`, `write_handoff`. Agent and human writes are approved automatically unless the project requires human approval; agents can never approve.

## Live co-editing
Press Edit on a document; everyone editing sees each other's changes; Propose change sends the merged text for review.

## CLI
`serve`, `mcp`, `mcp-config --project`, `bootstrap`, `set-password <email>`, `token create`, `sync`, `import`, `lint <path>`, `scaffold`, `drift --base --head`, `release-check --junit`, `export`, `audit-export`, `backup <out>`, `restore <file>`.

## Checks
```
cd server
uv run pytest -q
uv run python scripts/e2e.py          # real uvicorn process, prints E2E OK
uv run python scripts/mcp_smoke.py    # real stdio MCP child, prints MCP OK
uv run python scripts/collab_smoke.py # live co-editing over WebSocket
uv run python scripts/ai_smoke.py     # one cited answer with the configured provider, prints AI OK
uv run python scripts/doctor.py       # toolchain and AI setup report
uv run python scripts/bench_search.py
cd ../web && npm run build && npm run e2e
```
