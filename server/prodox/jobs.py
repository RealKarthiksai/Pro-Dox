"""Background jobs: ThreadPoolExecutor(2) + a `jobs` table (stand-in for Temporal). Inline mode runs synchronously."""
from __future__ import annotations

import json
import logging
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable

from . import db
from .auth import Ctx
from .config import Settings
from .db import Conn
from .errors import ProdoxError

log = logging.getLogger("prodox.jobs")
JobFn = Callable[[Conn, Ctx], dict[str, Any]]


class JobRunner:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.pool = None if settings.inline_jobs else ThreadPoolExecutor(2, thread_name_prefix="prodox-job")

    def submit(self, conn: Conn, ctx: Ctx, kind: str, fn: JobFn) -> dict[str, Any]:
        job_id = db.new_id("job_")
        conn.execute(
            "INSERT INTO jobs(id, org_id, project_id, kind, state, created_at) VALUES (?,?,?,?, 'queued', ?)",
            (job_id, ctx.org_id, ctx.project_id, kind, self.settings.now_iso()),
        )
        if self.pool is None:
            self._run(job_id, ctx, fn)
        else:
            self.pool.submit(self._run, job_id, ctx, fn)
        return get_job(conn, ctx, job_id)

    def _run(self, job_id: str, ctx: Ctx, fn: JobFn) -> None:
        conn = db.connect(self.settings)
        try:
            db.set_tenant(conn, ctx.org_id, ctx.project_id)
            conn.execute("UPDATE jobs SET state='running' WHERE id=?", (job_id,))
            state, result, error = "done", None, None
            try:
                result = fn(conn, ctx)
            except ProdoxError as exc:
                state, error = "failed", str(exc)
            except Exception:  # job failures must be recorded, never lost
                log.exception("job %s failed", job_id)
                state, error = "failed", "INTERNAL: see server log"
            conn.execute(
                "UPDATE jobs SET state=?, result=?, error=?, finished_at=? WHERE id=?",
                (state, json.dumps(result, default=str) if result is not None else None, error,
                 self.settings.now_iso(), job_id),
            )
        finally:
            conn.close()

    def shutdown(self) -> None:
        if self.pool:
            self.pool.shutdown(wait=True)


def get_job(conn: Conn, ctx: Ctx, job_id: str) -> dict[str, Any]:
    row = db.one(conn, "SELECT * FROM t_jobs WHERE id = ?", (job_id,))
    if not row:
        raise ProdoxError("NOT_FOUND", "job not found")
    row["result"] = json.loads(row["result"]) if row["result"] else None
    return {k: row[k] for k in ("id", "kind", "state", "result", "error", "created_at", "finished_at")}
