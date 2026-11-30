#!/usr/bin/env bash
# One-time local setup for Pro-Dox on macOS/Linux: tools, Python and Node dependencies.
# No AI model is downloaded; your agent tool brings its own LLM over MCP.
# Usage: scripts/setup.sh [-y] [--with-ollama] [--with-embeddings]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
YES=0
WITH_OLLAMA=0
WITH_EMBEDDINGS=0
ANSWER_MODEL="${PRODOX_ANSWER_MODEL:-qwen3:4b}"
EMBED_MODEL="${PRODOX_EMBED_MODEL:-embeddinggemma}"

for arg in "$@"; do
  case "$arg" in
    -y|--yes) YES=1 ;;
    --with-ollama) WITH_OLLAMA=1 ;;
    --with-embeddings) WITH_EMBEDDINGS=1; WITH_OLLAMA=1 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

have() { command -v "$1" >/dev/null 2>&1; }

confirm() {
  [ "$YES" -eq 1 ] && return 0
  read -r -p "$1 [y/N] " reply
  [[ "$reply" =~ ^([yY]|[yY][eE][sS])$ ]]
}

# install_tool <command> <brew formula> <label> <manual hint>
install_tool() {
  local cmd="$1" formula="$2" label="$3" hint="$4"
  if have "$cmd"; then echo "  ok       $label"; return 0; fi
  if [ "$(uname -s)" = "Darwin" ] && have brew; then
    confirm "$label is missing. Install it with: brew install $formula?" || { echo "$label is required: brew install $formula" >&2; exit 1; }
    brew install "$formula"
  else
    echo "$label is missing. $hint" >&2
    exit 1
  fi
}

echo "==> Checking tools"
install_tool git git "Git" "Install git with your package manager (apt install git, dnf install git, ...)."
install_tool uv uv "uv" "See https://docs.astral.sh/uv/getting-started/installation/"
install_tool node node "Node.js" "Install Node 20.9+ from https://nodejs.org or your package manager."

echo "==> Installing Python dependencies (uv sync)"
(cd "$ROOT/server" && uv sync)
echo "==> Installing reader dependencies (npm ci)"
(cd "$ROOT/web" && npm ci)

echo "==> No AI model is downloaded; your agent tool brings its own LLM over MCP."
if [ "$WITH_OLLAMA" -eq 1 ]; then
  if ! have ollama; then
    if [ "$(uname -s)" = "Darwin" ] && have brew && confirm "Ollama (free local AI) is missing. Install it with: brew install ollama?"; then
      brew install ollama
    else
      echo "  Install Ollama from https://ollama.com/download to enable local AI answers."
    fi
  fi
  if have ollama; then
    if ! ollama list >/dev/null 2>&1; then
      echo "==> Starting Ollama in the background"
      nohup ollama serve >/dev/null 2>&1 &
      for _ in $(seq 1 30); do ollama list >/dev/null 2>&1 && break; sleep 0.5; done
    fi
    if ollama list >/dev/null 2>&1; then
      models=("$ANSWER_MODEL")
      [ "$WITH_EMBEDDINGS" -eq 1 ] && models+=("$EMBED_MODEL")
      for m in "${models[@]}"; do
        echo "==> ollama pull $m"
        ollama pull "$m" || echo "warning: could not pull $m; answers stay extractive until it is available." >&2
      done
    else
      echo "warning: Ollama did not start; answers stay extractive. Start it, then run: ollama pull $ANSWER_MODEL" >&2
    fi
  else
    echo "warning: Ollama is not installed; answers stay extractive with citations." >&2
  fi
fi

echo "==> Doctor"
(cd "$ROOT/server" && uv run python scripts/doctor.py)
echo "Setup finished. Start Pro-Dox with: scripts/start.sh"
echo "Connect your agent tool (Claude Code, Cursor, Antigravity) with: cd server && uv run prodox mcp-config --project <id>"
