"""Connect an AI agent to a project: MCP config snippets and the list of connected agents."""
from __future__ import annotations

from fastapi import APIRouter

router = APIRouter(prefix="/api")
P = "/projects/{pid}"
