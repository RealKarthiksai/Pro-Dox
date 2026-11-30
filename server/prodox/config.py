from __future__ import annotations

import os
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable


# Pro-Dox's public GitHub OAuth App client id (device flow, no secret). Empty until registered; then the
# sign-in falls back to the gh CLI and a pasted token. PRODOX_GITHUB_CLIENT_ID overrides it.
DEFAULT_GITHUB_CLIENT_ID = ""


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name)
    return float(raw) if raw else default


@dataclass
class Settings:
    data_dir: Path = field(default_factory=lambda: Path.home() / ".prodox")
    lease_seconds: int = 900
    rate_rps: float = 30.0
    rate_burst: int = 60
    doc_budget: int = 5
    embedder: str = "hash"
    reranker: str = "heuristic"  # heuristic | cross-encoder | none
    answer_model: str = "qwen3:4b"
    bulk_model: str = "qwen3:4b"
    embed_model: str = "embeddinggemma"
    llm_provider: str = "none"  # none | auto | ollama | openai | anthropic; paid providers only when named
    ollama_url: str = "http://127.0.0.1:11434"
    openai_base_url: str | None = None
    openai_api_key: str | None = None
    anthropic_key: str | None = None
    watch_seconds: float = 10.0
    inline_jobs: bool = False
    extra_repo_roots: tuple[Path, ...] = ()
    cors_origins: tuple[str, ...] = tuple(
        f"http://{host}:{port}" for host in ("localhost", "127.0.0.1") for port in range(3000, 3011))
    # Host headers the API answers to besides localhost (DNS-rebinding guard); PRODOX_ALLOWED_HOSTS, comma separated.
    allowed_hosts: tuple[str, ...] = ()
    github_api: str = "https://api.github.com"
    github_web: str = "https://github.com"
    github_git_base: str = "https://github.com"
    github_client_id: str | None = None  # OAuth device flow only when set (public id, no secret)
    github_use_gh: bool = True
    clock: Callable[[], float] = time.time

    @property
    def db_path(self) -> Path:
        return self.data_dir / "prodox.db"

    @property
    def repos_dir(self) -> Path:
        return self.data_dir / "repos"

    @property
    def repo_roots(self) -> tuple[Path, ...]:
        """Directories a registered repository must live under: the managed repos dir plus PRODOX_REPO_ROOTS."""
        return (self.repos_dir, *self.extra_repo_roots)

    def now_iso(self) -> str:
        return datetime.fromtimestamp(self.clock(), tz=timezone.utc).isoformat(timespec="seconds")

    @classmethod
    def from_env(cls) -> "Settings":
        env = os.environ
        data_dir = Path(env["PRODOX_DATA_DIR"]) if env.get("PRODOX_DATA_DIR") else Path.home() / ".prodox"
        origins = tuple(o.strip() for o in env.get("PRODOX_CORS_ORIGINS", "").split(",") if o.strip())
        roots = tuple(Path(r) for r in env.get("PRODOX_REPO_ROOTS", "").split(os.pathsep) if r.strip())
        github_web = env.get("PRODOX_GITHUB_WEB", "https://github.com").rstrip("/")
        return cls(
            github_api=env.get("PRODOX_GITHUB_API", "https://api.github.com").rstrip("/"),
            github_web=github_web,
            github_git_base=env.get("PRODOX_GITHUB_GIT_BASE", github_web).rstrip("/"),
            github_client_id=env.get("PRODOX_GITHUB_CLIENT_ID", DEFAULT_GITHUB_CLIENT_ID).strip() or None,
            github_use_gh=env.get("PRODOX_GITHUB_USE_GH", "1").strip() != "0",
            data_dir=data_dir,
            extra_repo_roots=roots,
            **({"cors_origins": origins} if origins else {}),
            allowed_hosts=tuple(h.strip() for h in env.get("PRODOX_ALLOWED_HOSTS", "").split(",") if h.strip()),
            lease_seconds=int(_env_float("PRODOX_LEASE_SECONDS", 900)),
            rate_rps=_env_float("PRODOX_RATE_RPS", 30.0),
            rate_burst=int(_env_float("PRODOX_RATE_BURST", 60)),
            doc_budget=int(_env_float("PRODOX_DOC_BUDGET", 5)),
            embedder=env.get("PRODOX_EMBEDDER", "hash"),
            reranker=env.get("PRODOX_RERANKER", "heuristic").strip().lower(),
            answer_model=env.get("PRODOX_ANSWER_MODEL", "qwen3:4b"),
            bulk_model=env.get("PRODOX_BULK_MODEL", "qwen3:4b"),
            embed_model=env.get("PRODOX_EMBED_MODEL", "embeddinggemma"),
            llm_provider=env.get("PRODOX_LLM_PROVIDER", "none").strip().lower(),
            ollama_url=env.get("PRODOX_OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/"),
            openai_base_url=(env.get("PRODOX_OPENAI_BASE_URL") or "").rstrip("/") or None,
            openai_api_key=env.get("PRODOX_OPENAI_API_KEY") or None,
            anthropic_key=env.get("ANTHROPIC_API_KEY") or None,
            watch_seconds=_env_float("PRODOX_WATCH_SECONDS", 10.0),
        )
