"""Deterministic 150-doc evaluation corpus, golden questions, decision cases and tenant seeding.

Run from `server/`:
    uv run python scripts/eval_corpus.py --write    # regenerate examples/eval-corpus
    uv run python scripts/eval_corpus.py --check    # fail when the committed corpus differs from the generator
"""
from __future__ import annotations

import argparse
import filecmp
import json
import random
import shutil
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from prodox import auth, db, ingest
from prodox.config import Settings
from prodox.gitio import init_repo
from prodox.schema import DOC_TYPES, serialize

CORPUS_DIR = Path(__file__).resolve().parents[2] / "examples" / "eval-corpus"
SEED = 2026

SUBSYSTEMS = (
    "billing checkout inventory search auth notifications reporting shipping tax ledger webhooks cart pricing "
    "refunds subscriptions catalog media audit export import scheduler queue cache gateway analytics identity "
    "permissions sessions onboarding support"
).split()

# aspect -> synonym phrase used by the paraphrase questions (never contains the aspect's own words)
ASPECTS = {
    "retry policy": "repeated attempts after errors",
    "rate limits": "request volume caps",
    "data retention": "how long records are kept",
    "failover": "switching over to a standby node",
    "audit trail": "the history of who changed what",
    "capacity planning": "sizing for growth",
    "encryption": "scrambling stored secrets",
    "backup schedule": "periodic copies for restore",
    "alerting": "notifying on-call staff of trouble",
    "schema migration": "evolving table layouts",
    "timeouts": "waiting limits before giving up",
    "access control": "who may open what",
}
UNITS = ("seconds", "requests", "megabytes", "retries", "minutes", "records")
ENTITIES = ("tenant", "invoice", "session", "batch", "account")
FRESH = (
    "orchard compost trellis lantern pebble harbor meadow kettle saddle thimble quarry anchor bramble cobbler "
    "dovetail ember furrow gable hearth ivory jasmine kiln loom mortar nettle oxbow parsley quilt rafter spindle "
    "tallow umber vellum willow yarrow zephyr barley cider delta fennel"
).split()
SYLLABLES = "ba be bi bo bu da de di do du fa fe fi fo ga ge gi go ka ke ki ko la le li lo ma me mi mo na ne ni no pa pe pi po ra re ri ro sa se si so ta te ti to va ve vi vo za ze zi zo".split()
SUFFIXES = {"requirement": "limit", "adr": "decision", "runbook": "runbook", "architecture": "design"}
ID_VERBS = {"requirement": "require", "adr": "decide", "runbook": "describe", "architecture": "describe"}
PAD_WORDS = ("invoice charge refund billing cart price tax subscription retry idempotency ledger payment provider webhook "
             "queue worker lease heartbeat tenant project branch commit review approve search index chunk vector report export").split()


@dataclass
class Doc:
    id: str
    type: str
    title: str
    fm: dict[str, Any]
    body: str
    sub: str
    aspect: str
    comp: str
    num: int
    unit: str
    fail: str
    path: str = field(init=False)

    def __post_init__(self) -> None:
        self.path = f"docs/{DOC_TYPES[self.type].folder}/{self.id}.md"


def _word(rng: random.Random, used: set[str], syllables: int) -> str:
    while True:
        w = "".join(rng.choice(SYLLABLES) for _ in range(syllables))
        if w not in used:
            used.add(w)
            return w


def build_docs(id_offset: int = 0, canary: str | None = None) -> list[Doc]:
    """150 docs; text is identical for every offset so tenant copies differ only in IDs (and the canary sentence)."""
    rng = random.Random(SEED)
    used: set[str] = set()
    numbers = rng.sample(range(11, 990), 150)
    docs: list[Doc] = []
    for si, sub in enumerate(SUBSYSTEMS):
        vocab = [_word(rng, used, 3) for _ in range(6)]
        aspects = rng.sample(list(ASPECTS), 5)
        plan = [("requirement", 2001 + 2 * si), ("requirement", 2002 + 2 * si), ("adr", 2001 + si),
                ("runbook", 2001 + si), ("architecture", 2001 + si)]
        for di, (type_key, number) in enumerate(plan):
            aspect, num = aspects[di], numbers[si * 5 + di]
            comp, failtok = _word(rng, used, 3).capitalize(), _word(rng, used, 3)
            unit, entity = rng.choice(UNITS), rng.choice(ENTITIES)
            doc_id = f"{DOC_TYPES[type_key].prefix}-{number + id_offset}"
            title = f"{sub.capitalize()} {aspect} {SUFFIXES[type_key]}"
            s_comp = f"The {comp} component owns {aspect} for {sub} and records every change."
            s_fail = f"When {aspect} breaks, {sub} raises a {failtok} alarm and pauses the {entity} queue."
            s_num = f"{sub.capitalize()} {aspect} is capped at {num} {unit} for each {entity}."
            w = rng.sample(vocab, 3)
            fillers = [
                f"Operators of {sub} review {w[0]} and {w[1]} before each {w[2]} window.",
                f"Every {w[0]} change in {sub} is logged next to the {w[1]} record.",
                f"A {w[2]} check runs after the {w[0]} step completes.",
            ]
            rng.shuffle(fillers)
            fm: dict[str, Any] = {"id": doc_id, "type": type_key, "title": title, "status": "approved", "owner": "eval-team", "version": 1}
            if type_key == "requirement":
                fm.update(priority="must", verification="test",
                          acceptance=[f"{aspect} stays within {num} {unit} in 100 of 100 trials", f"the {comp} component reports the same limit"])
                body = (f"# {title}\n\n## Requirement\n\nThe {sub.capitalize()} service shall keep {aspect} within {num} {unit} for each {entity}.\n\n"
                        f"## Rationale\n\n{s_comp} {s_fail} {fillers[0]}\n")
            elif type_key == "adr":
                decision = rng.choice((
                    f"{sub.capitalize()} will route {aspect} through the {comp} component and cap it at {num} {unit} for each {entity}.",
                    f"We choose the {comp} component to manage {aspect} in {sub}, limited to {num} {unit} per {entity}.",
                    f"Decision: {aspect} in {sub} runs on {comp} with a ceiling of {num} {unit} for every {entity}.",
                ))
                fm.update(topics=[sub, aspect], decision=decision)
                body = f"# {title}\n\n## Context\n\n{fillers[0]} {fillers[1]}\n\n## Decision\n\n{decision}\n\n## Consequences\n\n{s_fail}\n"
            elif type_key == "runbook":
                body = (f"# {title}\n\n## Symptoms\n\n{s_fail}\n\n## Procedure\n\n1. Open the {comp} console for {sub}.\n"
                        f"2. Confirm {aspect} stays within {num} {unit} for each {entity}.\n3. {fillers[0]}\n")
            else:
                body = f"# {title}\n\n## Overview\n\n{s_comp} {fillers[0]}\n\n## Limits\n\n{s_num}\n\n## Failure handling\n\n{s_fail} {fillers[1]}\n"
            if canary:
                body += f"\nInternal tag {canary} identifies this tenant copy.\n"
            docs.append(Doc(doc_id, type_key, title, fm, body, sub, aspect, comp, num, unit, failtok))
    return docs


def write_corpus(dest: Path, id_offset: int = 0, canary: str | None = None) -> list[Doc]:
    docs = build_docs(id_offset, canary)
    for d in docs:
        path = dest / d.path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(serialize(d.fm, d.body), encoding="utf-8", newline="\n")
    return docs


def write_pad_docs(dest: Path, count: int) -> None:
    """Filler guides for the load test; same shape as scripts/bench_search.py."""
    rng = random.Random(5)
    for i in range(count):
        fm = {"id": f"GUIDE-{i:04d}", "type": "guide", "title": f"Guide {i} {rng.choice(PAD_WORDS)}", "status": "approved", "owner": "eval-team", "version": 1}
        body = "# Guide\n\n" + "\n\n".join(" ".join(rng.choices(PAD_WORDS, k=40)) + "." for _ in range(4)) + "\n"
        path = dest / "docs" / "guides" / f"GUIDE-{i:04d}.md"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(serialize(fm, body), encoding="utf-8", newline="\n")


def build_golden() -> list[dict[str, Any]]:
    rng = random.Random(7)
    docs = build_docs()
    rows: list[tuple[str, str, str]] = []  # (question, relevant id, kind)
    for d in rng.sample(docs, 20):
        rows.append((f"What does {d.id} {ID_VERBS[d.type]}?", d.id, "id"))
    for d in rng.sample(docs, 40):
        rows.append((f"Where is {d.title.lower()} described?", d.id, "title"))
    for i in range(100):
        d = rng.choice(docs)
        if i < 40:
            rows.append((f"What does the {d.comp} component do for {d.sub}?", d.id, "fact"))
        elif i < 70:
            rows.append((f"What happens in {d.sub} when a {d.fail} alarm is raised?", d.id, "fact"))
        else:
            rows.append((f"Which {d.sub} document mentions {d.num} {d.unit}?", d.id, "fact"))
    for d in rng.sample(docs, 40):
        rows.append((f"How does {d.sub} deal with {ASPECTS[d.aspect]}?", d.id, "paraphrase"))
    return [{"id": f"G{n:03d}", "q": q, "relevant": [rel], "kind": kind} for n, (q, rel, kind) in enumerate(rows, start=1)]


def build_decisions() -> list[dict[str, Any]]:
    rng = random.Random(13)
    adrs = [d for d in build_docs() if d.type == "adr"]

    def fresh_fm(n: int, topics: list[str], links: dict[str, list[str]] | None = None) -> dict[str, Any]:
        w = rng.sample(FRESH, 6)
        fm: dict[str, Any] = {"id": f"ADR-9{n:03d}", "type": "adr", "title": f"{w[0].capitalize()} {w[1]} policy", "status": "draft",
                              "owner": "eval-team", "version": 1, "topics": topics,
                              "decision": f"Adopt the {w[2]} {w[3]} rule and keep the {w[4]} near the {w[5]} for each shift."}
        if links:
            fm["links"] = links
        return fm

    cases: list[tuple[dict[str, Any], list[str]]] = []
    for i in range(50):  # shared topic with an approved ADR
        adr = adrs[i % len(adrs)]
        cases.append((fresh_fm(len(cases), [adr.sub, rng.choice(FRESH)]), [adr.id]))
    for i in range(50):  # new topics, decision text restating one ADR
        adr = adrs[(i * 7) % len(adrs)]
        fm = fresh_fm(len(cases), rng.sample(FRESH, 2))
        fm["title"], fm["decision"] = adr.title, adr.fm["decision"].replace(str(adr.num), str(adr.num + 1))
        cases.append((fm, [adr.id]))
    for i in range(50):  # new topics, decision text restating two ADRs at once
        first, second = adrs[i % len(adrs)], adrs[(i + 7 + i // 30) % len(adrs)]
        fm = fresh_fm(len(cases), rng.sample(FRESH, 2))
        fm["title"], fm["decision"] = f"{first.title} with {second.title}", f"{first.fm['decision']} {second.fm['decision']}"
        cases.append((fm, [first.id, second.id]))
    for i in range(40):  # hard negatives: the aspect of an ADR in a different (invented) subsystem
        adr = adrs[(i * 5) % len(adrs)]
        w = rng.sample(FRESH, 4)
        fm = fresh_fm(len(cases), rng.sample(FRESH, 2))
        fm["title"] = f"{w[0].capitalize()} {adr.aspect} policy"
        fm["decision"] = f"Adopt the {w[1]} approach to {adr.aspect} in {w[2]} with a ceiling of {w[3]} shifts."
        cases.append((fm, []))
    for _ in range(40):  # unrelated
        cases.append((fresh_fm(len(cases), rng.sample(FRESH, 2)), []))
    for i in range(40):  # shared topic but explicitly superseded
        adr = adrs[(i * 3) % len(adrs)]
        cases.append((fresh_fm(len(cases), [adr.sub, rng.choice(FRESH)], {"supersedes": [adr.id]}), []))
    return [{"case": f"D{n:03d}", "fm": fm, "expect": expect} for n, (fm, expect) in enumerate(cases, start=1)]


def _jsonl(rows: list[dict[str, Any]]) -> str:
    return "".join(json.dumps(r, ensure_ascii=True) + "\n" for r in rows)


def write_all(dest: Path) -> None:
    write_corpus(dest)
    (dest / "golden.jsonl").write_text(_jsonl(build_golden()), encoding="utf-8", newline="\n")
    (dest / "decisions.jsonl").write_text(_jsonl(build_decisions()), encoding="utf-8", newline="\n")


def load_jsonl(name: str) -> list[dict[str, Any]]:
    return [json.loads(line) for line in (CORPUS_DIR / name).read_text(encoding="utf-8").splitlines() if line.strip()]


def seed_corpus(
    settings: Settings, org_id: str, owner_email: str, project: str, id_offset: int = 0, canary: str | None = None,
    existing_token: str | None = None, pad_docs: int = 0,
) -> tuple[str, str]:
    """Creates (or reuses) the org, writes a corpus repo under repos_dir, registers and syncs it."""
    repo = settings.repos_dir / f"{org_id}-{project}"
    write_corpus(repo, id_offset, canary)
    if pad_docs:
        write_pad_docs(repo, pad_docs)
    init_repo(repo)
    conn = db.connect(settings)
    try:
        raw = existing_token or auth.bootstrap_org(conn, org_id, org_id.capitalize(), owner_email)[1]
        tok = auth.authenticate(conn, raw)
        pid = auth.create_project(conn, auth.org_ctx(conn, tok), org_id, project, "standard", str(repo))["id"]
        ctx = auth.resolve_ctx(conn, tok, pid)
        db.set_tenant(conn, ctx.org_id, ctx.project_id)
        ingest.sync_project(conn, ctx)
    finally:
        conn.close()
    return raw, pid


def check() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="prodox-evalcorpus-"))
    try:
        write_all(tmp)
        bad = [str(p.relative_to(tmp)) for p in sorted(tmp.rglob("*")) if p.is_file()
               and not ((CORPUS_DIR / p.relative_to(tmp)).is_file() and filecmp.cmp(p, CORPUS_DIR / p.relative_to(tmp), shallow=False))]
        extra = [str(p.relative_to(CORPUS_DIR)) for p in (CORPUS_DIR / "docs").rglob("*.md") if not (tmp / p.relative_to(CORPUS_DIR)).is_file()]
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    for name in bad:
        print(f"differs or missing: {name}")
    for name in extra:
        print(f"not generated: {name}")
    print("eval corpus is up to date" if not (bad or extra) else "eval corpus is stale: run --write")
    return 1 if bad or extra else 0


def main() -> int:
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--write", action="store_true")
    group.add_argument("--check", action="store_true")
    args = parser.parse_args()
    if args.check:
        return check()
    shutil.rmtree(CORPUS_DIR / "docs", ignore_errors=True)
    write_all(CORPUS_DIR)
    print(f"wrote {len(build_docs())} docs, {len(build_golden())} golden questions, {len(build_decisions())} decision cases to {CORPUS_DIR}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
