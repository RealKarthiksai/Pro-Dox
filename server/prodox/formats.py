"""Document formats: plain Markdown, or a Pro-Dox doc (header block) of one of the registered doc types.

The list of types comes from `schema.DOC_TYPES`; this module only adds plain-language help text and the
"Change format" conversion, which goes through the normal proposal/approval path.
"""
from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from . import agents, auth, db, ingest
from .auth import Ctx, get_conn, project_ctx, require
from .db import Conn
from .errors import ProdoxError
from .schema import DOC_TYPES, canonicalize, plain_fm, serialize

PLAIN = "plain"

# key -> (name, what it is, how to read it, advantage, disadvantage). Only these formats are offered to people;
# specialist types (threat, hazard, safety case, ...) stay available to tools but are not shown.
_HELP: dict[str, tuple[str, str, str, str, str]] = {
    PLAIN: ("Plain Markdown", "An ordinary Markdown file, exactly as GitHub shows it.",
            "Read it top to bottom; lines starting with # are headings.",
            "Works everywhere, and nothing extra is added to your file.",
            "No status or owner, so Pro-Dox cannot track reviews or out-of-date pages."),
    "prodox": ("Pro-Dox doc (header block)", "A Markdown file with a short header block between --- lines that Pro-Dox reads.",
               "The header says what the doc is, who owns it and its status; the text follows.",
               "Pro-Dox can track status, versions, owners and links to code.",
               "Other tools show the header block as plain text at the top."),
    "guide": ("Guide (how-to)", "A how-to guide that walks a reader through a task.", "Follow it from the top.",
              "Friendly for new readers.", "Less precise than a requirement or a runbook."),
    "prd": ("PRD (product requirements)", "Describes what to build and why.", "Start with the problem, then the goals.",
            "Keeps everyone agreed on the goal.", "Goes out of date if nobody owns it."),
    "requirement": ("Requirement", "One thing the product shall do, with a way to check it.",
                    "Read the “shall” sentence, then how it is checked.",
                    "Testable and traceable to code and tests.", "Needs precise wording; vague words are rejected."),
    "architecture": ("Architecture", "Explains how the system is put together.", "Read the overview, then each part.",
                     "Gives newcomers the big picture.", "Needs updating when the design changes."),
    "adr": ("Decision record (ADR)", "Records one decision, the reasons for it and the options turned down.",
            "Read the decision first, then why it was made.",
            "Explains why things are the way they are.", "Must be replaced by a new record, not edited, when the decision changes."),
    "api": ("API description", "Describes an interface that other programs call.", "Read each endpoint or function and its inputs.",
            "One place to look before calling the API.", "Drifts from the code unless someone keeps it linked."),
    "data-model": ("Data model", "Describes the data the system stores and how it fits together.",
                   "Read each table or object and its fields.", "Makes changes to stored data safer.",
                   "Needs updating with every schema change."),
    "conventions": ("Conventions", "The team's agreed way of doing things, such as naming or code style.",
                    "Skim the rules; each one stands alone.", "Saves the same debates coming up again.",
                    "Easy to ignore if nobody checks it."),
    "glossary": ("Glossary", "A list of words the team uses and what they mean.", "Look up the word you need.",
                 "Everyone means the same thing by the same word.", "Only useful if people add new words to it."),
    "test-spec": ("Test plan", "Describes what is tested and how.", "Read each test case and its expected result.",
                  "Shows which requirements are covered.", "Needs updating when the requirements change."),
    "runbook": ("Runbook", "Step-by-step instructions for an operational task.", "Follow the numbered steps in order.",
                "Anyone can do the task, even under pressure.", "Steps break silently when systems change."),
}


def _extras(type_key: str, title: str) -> dict[str, Any]:
    """Defaults for a type's required header fields so a converted doc starts valid."""
    if type_key == "requirement":
        return {"priority": "should", "verification": "inspection", "acceptance": ["Reviewed and agreed by the team."]}
    if type_key == "adr":
        return {"decision": title, "topics": []}
    return {}


def _example(key: str) -> str:
    if key == PLAIN:
        return "# Setup guide\n\nInstall the tools, then run the setup script.\n"
    type_key = "guide" if key == "prodox" else key
    dt = DOC_TYPES[type_key]
    fm = {"id": f"{dt.prefix}-example", "type": type_key, "title": "Example", "status": "draft", "owner": "you",
          "version": 1, **_extras(type_key, "Example")}
    return serialize(canonicalize(fm), "# Example\n\nThe text goes here.\n")


def _card(key: str) -> dict[str, Any]:
    name, what, read, plus, minus = _HELP[key]
    return {"key": key, "name": name, "what": what, "how_to_read": read, "advantage": plus, "disadvantage": minus,
            "example": _example(key), "changeable": key != "prodox"}


def format_cards() -> list[dict[str, Any]]:
    """Plain, header block, then the registry's doc types (in registry order) that have plain-language help."""
    return [_card(PLAIN), _card("prodox"), *(_card(k) for k in DOC_TYPES if k in _HELP)]


def format_of(fm: dict[str, Any]) -> str:
    return PLAIN if fm.get("plain") else str(fm.get("type"))


def convert(fm: dict[str, Any], body: str, path: str, target: str, allow_plain: bool) -> str:
    """New file content for `target` (the id changes when the type does; plain ids follow the path)."""
    if target == format_of(fm):
        raise ProdoxError("INVALID_INPUT", "the document already has that format")
    if target == PLAIN:
        if not allow_plain:
            raise ProdoxError("INVALID_INPUT", "plain Markdown is available in repositories opened from GitHub or a folder")
        return body
    if target not in DOC_TYPES:
        raise ProdoxError("INVALID_INPUT", f"unknown format {target}")
    slug = plain_fm(path, body)["id"].split("-", 1)[1]
    base = {k: v for k, v in fm.items() if k != "plain"}
    new = {**base, "id": f"{DOC_TYPES[target].prefix}-{slug}", "type": target,
           **{k: v for k, v in _extras(target, str(fm.get("title") or slug)).items() if k not in base}}
    return serialize(canonicalize(new), body)


router = APIRouter(prefix="/api")
P = "/projects/{pid}"


class FormatBody(BaseModel):
    format: str = Field(min_length=1, max_length=50)
    branch: str | None = None


class DefaultFormatBody(BaseModel):
    format: str = Field(min_length=1, max_length=50)


@router.get("/formats")
def formats() -> list[dict[str, Any]]:
    return format_cards()


@router.post(P + "/docs/{doc_id}/format")
def change_format(doc_id: str, body: FormatBody, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    if ctx.actor_type != "human":
        raise ProdoxError("FORBIDDEN", "only people change a document's format")
    proj = auth.get_project(conn, ctx)
    branch = ingest.check_branch(body.branch or proj["default_branch"])
    doc = db.one(conn, "SELECT path, fm, body FROM t_docs WHERE branch = ? AND doc_id = ? AND tombstoned = 0", (branch, doc_id))
    if not doc:
        raise ProdoxError("NOT_FOUND", f"document {doc_id} not found")
    content = convert(json.loads(doc["fm"]), doc["body"], doc["path"], body.format, proj["doc_scope"] == "all")
    return agents.propose(conn, ctx, path=doc["path"], content=content, rationale=f"Change format to {body.format}",
                          branch=branch, replaces=doc_id)


@router.patch(P + "/default-format")
def set_default_format(body: DefaultFormatBody, ctx: Ctx = Depends(project_ctx), conn: Conn = Depends(get_conn)) -> dict[str, str]:
    require(ctx, "settings")
    if body.format != PLAIN and body.format not in DOC_TYPES:
        raise ProdoxError("INVALID_INPUT", f"unknown format {body.format}")
    with db.tx(conn):
        conn.execute("UPDATE projects SET default_format = ? WHERE id = ? AND org_id = ?", (body.format, ctx.project_id, ctx.org_id))
        db.audit(conn, ctx, "default_format", ctx.project_id, {"format": body.format})
    return {"default_format": body.format}
