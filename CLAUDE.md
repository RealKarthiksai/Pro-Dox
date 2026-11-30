# Pro-Dox (local MVP)

Git-backed docs for people and AI agents. Plan: `Pro-Dox-Plan.html`. Decisions: `docs/adr/`.

## Layout
- `server/prodox/` Python 3.12 package (FastAPI REST `api.py`, MCP stdio `mcp_server.py`, CLI `cli.py`)
- `server/tests/` pytest suite named after plan test IDs (T0-01 ...); `server/scripts/` e2e, mcp_smoke, bench_search
- `web/` Next.js reader (client components, token in localStorage); `examples/sample-repo/` demo repo
- Stand-ins behind small interfaces: SQLite views for RLS, in-process BM25+dense index, thread pool jobs, bearer tokens

## Rules
- Tenant data is read through `t_<table>` views after `db.set_tenant`; permissions go through `auth.can` / `auth.require`.
- Agent, importer and human writes are approved by default; with the project setting `require_human_approval` they start `agent_proposed` / `unverified` and only a human reviewer approves. Agents never approve, reject or transition.
- Never print to stdout in MCP mode. Git writes use a temporary worktree only.

## Commands (run from the folder shown)
- `powershell -ExecutionPolicy Bypass -File scripts\setup.ps1` (Windows) or `sh scripts/setup.sh` once, then `scripts\start.ps1` / `sh scripts/start.sh`
- `cd server; uv sync; uv run pytest -q`
- `cd server; uv run python scripts/e2e.py` (prints `E2E OK`) and `uv run python scripts/mcp_smoke.py` (prints `MCP OK`)
- `cd server; uv run python scripts/collab_smoke.py` (prints `COLLAB OK`)
- `cd server; uv run python scripts/ai_smoke.py` (prints `AI OK mode=...`)
- `cd server; uv run prodox serve --demo` then `cd web; npm install; npm run dev`
- `cd web; npm run build`
- `cd web; npm run e2e`
