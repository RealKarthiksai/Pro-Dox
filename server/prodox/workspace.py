"""What the project workspace shows besides docs: the notes agents leave when they stop working on a task. Read-only."""
from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends, Query

from . import db
from .auth import Ctx, get_conn, project_ctx, require
from .db import Conn
from .schema import redact_injection

router = APIRouter(prefix="/api")
P = "/projects/{pid}"


@router.get(P + "/handoffs")
def list_handoffs(limit: int = Query(50, ge=1, le=200), ctx: Ctx = Depends(project_ctx),
                  conn: Conn = Depends(get_conn)) -> list[dict[str, Any]]:
    require(ctx, "read")

    def text(value: str | None) -> str | None:
        return redact_injection(value) if value and ctx.actor_type == "agent" else value

    return [{"id": r["id"], "task_id": r["task_id"], "task_title": text(r["task_title"]), "summary": text(r["summary"]),
             "done": [text(s) for s in json.loads(r["done"])], "next_steps": [text(s) for s in json.loads(r["next_steps"])],
             "actor": r["actor"], "created_at": r["created_at"]}
            for r in db.rows(conn, "SELECT h.*, t.title AS task_title FROM t_handoffs h LEFT JOIN t_tasks t ON t.id = h.task_id "
                                   "ORDER BY h.id DESC LIMIT ?", (limit,))]
