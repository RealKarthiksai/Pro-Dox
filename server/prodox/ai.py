"""Context packs for agents and cited answers (a local or configured LLM when available, extractive otherwise)."""
from __future__ import annotations

import json
import logging
import re
from typing import Any

from . import agents, auth, db, providers, search
from .auth import Ctx, require
from .db import Conn
from .providers import LLM, AnthropicLLM  # noqa: F401 - re-exported for callers and tests
from .schema import DATA_NOTE, links_of, redact_injection, scan_injection

log = logging.getLogger("prodox.ai")

SYSTEM_PROMPT = (
    "You answer questions about a software project using only the numbered documents provided. "
    "Cite sources as [n]. If the documents do not answer the question, say so. " + DATA_NOTE
)
_USABLE = ("approved", "in_review", "agent_proposed", "unverified")


def get_llm(conn: Conn) -> LLM | None:
    return providers.get_llm(conn.settings)


_tokens = search.approx_tokens


def _doc_rows(conn: Conn, branch: str, doc_ids: list[str]) -> list[dict[str, Any]]:
    out = []
    for doc_id in dict.fromkeys(doc_ids):
        row = db.one(conn, "SELECT * FROM t_docs WHERE branch = ? AND doc_id = ? AND tombstoned = 0 AND blocked = 0", (branch, doc_id))
        if row and row["status"] in _USABLE:
            out.append(row)
    return out


def context_pack(
    conn: Conn, ctx: Ctx, task_id: str, budget_tokens: int = 4000, branch: str | None = None
) -> dict[str, Any]:
    require(ctx, "read")
    branch = branch or auth.get_project(conn, ctx)["default_branch"]
    task = agents.get_task(conn, ctx, task_id)
    handoff = agents.latest_handoff(conn, task_id)
    items: list[dict[str, Any]] = []
    omitted: list[str] = []
    used = 0
    seen: set[str] = set()

    def add(kind: str, item_id: str, title: str, text: str, row: dict[str, Any] | None = None, always: bool = False,
            short: str | None = None, flagged: bool = False) -> None:
        nonlocal used
        flags = ["suspicious"] if flagged or scan_injection(text) else []
        text = redact_injection(text)
        truncated = False
        remaining = budget_tokens - used
        if _tokens(text) > remaining:
            if always:
                text, truncated = (short or text), True
            elif remaining >= 100:
                text, truncated = text[: remaining * 4].rstrip() + " ...", True
            else:
                omitted.append(item_id)
                return
        used += _tokens(text)
        items.append({
            "kind": kind, "id": item_id, "title": title, "status": row["status"] if row else None,
            "trust": row["trust"] if row else None, "path": row["path"] if row else None,
            "updated_at": row["updated_at"] if row else None, "text": text, "truncated": truncated, "flags": flags,
            "tokens": _tokens(text),
        })
        seen.add(item_id)

    def add_doc(kind: str, row: dict[str, Any], always: bool = False) -> None:
        if row["doc_id"] in seen:
            return
        fm = json.loads(row["fm"])
        short = f"{row['title']}: {fm.get('decision', '')}".strip(": ")
        add(kind, row["doc_id"], row["title"], row["body"], row, always, short)

    task_text = f"{task['title']}\nrequirements: {', '.join(task['requirement_ids']) or 'none'}\npaths: {', '.join(task['paths']) or 'none'}"
    add("task", task["id"], task["title"], task_text, always=True)
    if handoff:
        add("handoff", f"handoff:{task['id']}", "Latest handoff",
            f"{handoff['summary']}\ndone: {'; '.join(handoff['done'])}\nnext: {'; '.join(handoff['next_steps'])}", always=True)

    req_rows = _doc_rows(conn, branch, [*task["requirement_ids"], *([task["doc_id"]] if task["doc_id"] else [])])
    for row in req_rows:
        add_doc("requirement" if row["type"] == "requirement" else "doc", row)
    linked = [links_of(json.loads(r["fm"])) for r in req_rows]
    for row in _doc_rows(conn, branch, [d for ln in linked for d in ln["decisions"]]):
        add_doc("decision", row, always=True)  # linked ADRs are never dropped
    contracts = [d for ln in linked for d in (*ln["implements"], *ln["depends_on"]) if ":" not in d]
    for row in _doc_rows(conn, branch, contracts):
        if row["type"] in ("api", "data-model"):
            add_doc("contract", row)
    for row in _doc_rows(conn, branch, [r["doc_id"] for r in db.rows(conn, "SELECT doc_id FROM t_docs WHERE branch = ? AND type = 'conventions'", (branch,))]):
        add_doc("conventions", row)
    owners = {r["doc_id"]: r["owner"] for r in db.rows(conn, "SELECT doc_id, owner FROM t_docs WHERE branch = ?", (branch,)) if r["doc_id"] in seen}
    if owners:
        add("owners", "owners", "Document owners", "\n".join(f"{d}: {o}" for d, o in sorted(owners.items())))
    for item in search.section_pack(conn, ctx, task["title"], branch, k=8, budget_tokens=max(0, budget_tokens - used))["items"]:
        if item["doc_id"] not in seen:
            add("search", item["doc_id"], item["title"], f"{item['cite']}\n{item['text']}", item,
                flagged="suspicious" in item["flags"])
    return {"task": task, "handoff": handoff, "branch": branch, "budget_tokens": budget_tokens, "used_tokens": used,
            "omitted": omitted, "items": items, "note": DATA_NOTE}


def render_pack(pack: dict[str, Any]) -> str:
    """Prompt-ready text: every item sits in a <document> block so it reads as data."""
    parts = [pack["note"]]
    for n, item in enumerate(pack["items"], start=1):
        attrs = " ".join(f'{k}="{item[k]}"' for k in ("id", "kind", "status", "trust", "path", "updated_at") if item.get(k))
        parts.append(f"<document index={n} {attrs}>\n{item['text']}\n</document>")
    return "\n\n".join(parts)


# ---- answers -----------------------------------------------------------------

def _sentences(body: str) -> list[str]:
    body = re.sub(r"<!--.*?-->", "", body, flags=re.S)
    body = re.sub(r"```.*?```", "", body, flags=re.S)
    out = []
    for line in body.splitlines():
        line = line.strip()
        if not line or line.startswith(("#", "---", "|", ">")):
            continue
        out.extend(s.strip() for s in re.split(r"(?<=[.!?])\s+", re.sub(r"^[-*]\s+|^\d+\.\s+", "", line)) if s.strip())
    return out


def _extractive(conn: Conn, ctx: Ctx, question: str, hits: list[dict[str, Any]], branch: str) -> dict[str, Any]:
    q = {t for t in search.tokenize(question) if t not in search.STOPWORDS}
    scored: list[tuple[float, int, str, dict[str, Any]]] = []
    rows = {r["doc_id"]: r for r in _doc_rows(conn, branch, [h["doc_id"] for h in hits])}
    for rank, hit in enumerate(hits):
        row = rows.get(hit["doc_id"])
        if not row:
            continue
        for sentence in _sentences(row["body"]):
            if scan_injection(sentence):
                continue
            overlap = len(q & set(search.tokenize(sentence)))
            if overlap:
                scored.append((overlap / (1 + 0.1 * rank), rank, sentence, hit))
    if not scored and hits and hits[0]["doc_id"] in search.EXACT_ID_RE.findall(question) and hits[0]["doc_id"] in rows:
        # The question names a document by ID: lead with that document's own opening statements.
        scored = [(1.0, 0, s, hits[0]) for s in _sentences(rows[hits[0]["doc_id"]]["body"])[:3]]
    scored.sort(key=lambda s: (-s[0], s[1]))
    chosen, numbers, citations = [], {}, []
    for _, _, sentence, hit in scored[:3]:
        if hit["doc_id"] not in numbers:
            numbers[hit["doc_id"]] = len(numbers) + 1
            citations.append({"n": numbers[hit["doc_id"]], "doc_id": hit["doc_id"], "title": hit["title"],
                              "path": hit["path"], "status": hit["status"], "trust": hit["trust"], "updated_at": hit["updated_at"],
                              "cite": hit["cite"]})
        chosen.append(f"{sentence} [{numbers[hit['doc_id']]}]")
    if not chosen:
        return {"answer": "The indexed documents do not answer this question.", "citations": [], "mode": "extractive"}
    return {"answer": " ".join(chosen), "citations": citations, "mode": "extractive"}


def answer(conn: Conn, ctx: Ctx, question: str, branch: str | None = None, llm: LLM | None = None) -> dict[str, Any]:
    require(ctx, "read")
    branch = branch or auth.get_project(conn, ctx)["default_branch"]
    hits = search.search(conn, ctx, question, branch, k=5)
    llm = llm if llm is not None else get_llm(conn)
    if llm is None or not hits:
        return _extractive(conn, ctx, question, hits, branch)
    rows = _doc_rows(conn, branch, [h["doc_id"] for h in hits])
    blocks = [
        f'<document index={n} id="{r["doc_id"]}" status="{r["status"]}">\n{redact_injection(r["body"])[:6000]}\n</document>'
        for n, r in enumerate(rows, start=1)
    ]
    try:
        text = llm.complete(SYSTEM_PROMPT, "\n\n".join(blocks) + f"\n\nQuestion: {question}", conn.settings.answer_model)
    except Exception as exc:  # network/API failure: degrade to extractive and say so
        log.warning("LLM answer failed (%s); using extractive answer", type(exc).__name__)
        return {**_extractive(conn, ctx, question, hits, branch), "warning": "LLM unavailable"}
    cites = {h["doc_id"]: h["cite"] for h in hits}
    citations = [{"n": n, "doc_id": r["doc_id"], "title": r["title"], "path": r["path"], "status": r["status"], "trust": r["trust"],
                  "updated_at": r["updated_at"], "cite": cites[r["doc_id"]]} for n, r in enumerate(rows, start=1)]
    return {"answer": text, "citations": citations, "mode": "llm", "provider": llm.name}
