"""Import an existing repo: scan, generate docs (every statement sourced), gap report, review queue.

Generated docs are `approved` by default, or `unverified` when the project requires human approval (D-09).
"""
from __future__ import annotations

import ast
import json
import posixpath
import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from typing import Any

import yaml

from . import auth, db, ingest
from .auth import Ctx, TokenRow, require
from .db import Conn
from .errors import ProdoxError
from .gitio import SKIP_DIRS, LocalGit
from .schema import DOC_TYPES, FrontMatterError, parse
from .symbols import Symbol, ext_of, extract_symbols

CODE_EXT = {".py", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".go", ".java"}
CONFIG_NAMES = {
    "pyproject.toml", "package.json", "tsconfig.json", "makefile", ".editorconfig", "dockerfile", "go.mod", "pom.xml",
    "requirements.txt", ".eslintrc", ".eslintrc.json", ".prettierrc", "ruff.toml", "setup.cfg",
}
OPENAPI_EXT = {".yaml", ".yml", ".json"}
ROUTE_PATTERNS = (
    re.compile(r"""@\w+\.(get|post|put|delete|patch)\(\s*["'](/[^"']*)["']"""),
    re.compile(r"""@\w+\.route\(\s*["'](/[^"']*)["'](?:.*?methods\s*=\s*\[\s*["'](\w+)["'])?"""),
    re.compile(r"""\b(?:app|router)\.(get|post|put|delete|patch)\(\s*["'`](/[^"'`]*)["'`]"""),
    re.compile(r"""@(Get|Post|Put|Delete|Patch)Mapping\(\s*(?:value\s*=\s*)?"(/[^"]*)\""""),
    re.compile(r"""HandleFunc\(\s*"(/[^"]*)\""""),
)
GAP_TYPES = {
    "standard": ["prd", "requirement", "architecture", "adr", "api", "data-model", "conventions", "glossary", "test-spec", "changelog"],
    "enterprise": ["module", "threat", "risk"],
    "safety": ["hazard", "safety-case"],
}
GAP_LABELS = {
    "prd": "Product requirements (PRD)", "requirement": "Requirements (ISO 29148)", "architecture": "Architecture (arc42 + C4)",
    "adr": "Decisions (ADR)", "api": "API contracts", "data-model": "Data model", "conventions": "Conventions (AGENTS.md / CLAUDE.md)",
    "glossary": "Glossary", "test-spec": "Test strategy and specs", "changelog": "Changelog", "module": "Module docs",
    "threat": "Threat model (STRIDE)", "risk": "Risk register", "hazard": "Hazard analysis", "safety-case": "Safety case",
}


def src(path: str, start: int, end: int | None = None) -> str:
    return f"([src]({path}#L{start}-L{end or start}))"


def module_of(path: str) -> str:
    parts = path.split("/")
    if "src" in parts[:-1]:
        i = parts.index("src")
        if i + 1 < len(parts) - 1:
            return parts[i + 1]
        return parts[i - 1] if i > 0 else "src"
    return parts[0] if len(parts) > 1 else "(root)"


def safe_module_id(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]", "-", name).strip("-") or "root"


@dataclass
class RepoScan:
    files: list[str]
    texts: dict[str, str]
    symbols: dict[str, list[Symbol]] = field(default_factory=dict)
    modules: dict[str, list[str]] = field(default_factory=lambda: defaultdict(list))
    edges: dict[tuple[str, str], tuple[str, int]] = field(default_factory=dict)
    fan_in: Counter = field(default_factory=Counter)
    churn: Counter = field(default_factory=Counter)
    routes: list[tuple[str, str, str, int]] = field(default_factory=list)  # method, route, path, line
    has_api: bool = False


def _skipped(path: str) -> bool:
    return any(part in SKIP_DIRS for part in path.split("/")[:-1])


def _python_imports(text: str) -> list[tuple[str, int]]:
    try:
        tree = ast.parse(text)
    except SyntaxError:
        return []
    out = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            out += [(a.name, node.lineno) for a in node.names]
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            out.append((node.module, node.lineno))
    return out


_JS_IMPORT = re.compile(r"""(?:from|require\()\s*['"](\.{1,2}/[^'"]+)['"]""")


def scan_repo(git: LocalGit, ref: str) -> RepoScan:
    files = [f for f in git.ls_tree(ref) if not _skipped(f)]
    wanted = [
        f for f in files
        if ext_of(f) in CODE_EXT or f.rsplit("/", 1)[-1].lower() in CONFIG_NAMES or ext_of(f) in (".sql", ".md")
        or ext_of(f) in OPENAPI_EXT
    ]
    scan = RepoScan(files=files, texts=git.read_files(ref, wanted))
    code_files = sorted(f for f in files if ext_of(f) in CODE_EXT and f in scan.texts)
    for f in code_files:
        scan.modules[module_of(f)].append(f)
        scan.symbols[f] = extract_symbols(f, scan.texts[f])
    known = set(scan.modules)
    fileset = set(files)
    for f in code_files:
        mod, text = module_of(f), scan.texts[f]
        if ext_of(f) == ".py":
            for name, line in _python_imports(text):
                parts = name.split(".")
                target = parts[1] if parts[0] == "src" and len(parts) > 1 else parts[0]
                if target in known and target != mod:
                    scan.edges.setdefault((mod, target), (f, line))
        else:
            for m in _JS_IMPORT.finditer(text):
                base = posixpath.normpath(posixpath.join(posixpath.dirname(f), m.group(1)))
                found = next((c for c in (base, *(base + e for e in CODE_EXT), *(f"{base}/index{e}" for e in CODE_EXT))
                              if c in fileset), None)
                if found and module_of(found) != mod:
                    scan.edges.setdefault((mod, module_of(found)), (f, text.count("\n", 0, m.start()) + 1))
        for i, line in enumerate(text.splitlines(), start=1):
            for pat in ROUTE_PATTERNS:
                m = pat.search(line)
                if m:
                    groups = [g for g in m.groups() if g]
                    route = next((g for g in groups if g.startswith("/")), None)
                    method = next((g for g in groups if not g.startswith("/")), "ANY")
                    if route:
                        scan.routes.append((method.upper(), route, f, i))
                    break
    for (_, dst) in scan.edges:
        scan.fan_in[dst] += 1
    for path, count in git.churn(ref).items():
        if path in scan.texts and ext_of(path) in CODE_EXT:
            scan.churn[module_of(path)] += count
    scan.has_api = bool(scan.routes) or any(_is_openapi(scan.texts.get(f, "")) for f in files if ext_of(f) in OPENAPI_EXT)
    return scan


def _is_openapi(text: str) -> bool:
    head = text[:400]
    return bool(re.search(r"^\s*(openapi|swagger)\s*[:=]|\"(openapi|swagger)\"\s*:", head, re.M))


def _fm(doc_id: str, type_key: str, title: str) -> dict[str, Any]:
    return {"id": doc_id, "type": type_key, "title": title, "status": "unverified", "owner": "unassigned", "version": 1}


@dataclass
class Generated:
    fm: dict[str, Any]
    body: str
    confidence: float
    meta: dict[str, Any] = field(default_factory=dict)

    @property
    def path(self) -> str:
        return f"docs/{DOC_TYPES[self.fm['type']].folder}/{self.fm['id']}.md"


def _lines(scan: RepoScan, path: str) -> int:
    return max(1, len(scan.texts[path].splitlines()))


def _architecture(scan: RepoScan, project: str) -> Generated | None:
    if not scan.modules:
        return None
    body = ["# Architecture overview", "", "## Containers", ""]
    for mod, files in sorted(scan.modules.items()):
        first = files[0]
        symbols = sum(len(scan.symbols[f]) for f in files)
        body.append(f"- Module `{mod}` has {len(files)} source files and {symbols} symbols {src(first, 1, _lines(scan, first))}")
    if scan.edges:
        body += ["", "## Dependencies", ""]
        for (a, b), (path, line) in sorted(scan.edges.items()):
            body.append(f"- `{a}` imports `{b}` {src(path, line)}")
    body += ["", "## C4 context", "", "```mermaid", "flowchart LR", f'  user["Users and clients"] --> system["{project}"]']
    if scan.routes:
        body += ["```", ""]
        method, route, path, line = scan.routes[0]
        body.append(f"- The system exposes HTTP routes such as `{method} {route}` {src(path, line)}")
    else:
        body += ["```"]
    body += ["", "## C4 container", "", "```mermaid", "flowchart LR"]
    for mod in sorted(scan.modules):
        node = re.sub(r"\W", "_", mod)
        body.append(f'  {node}["{mod}"]')
    for (a, b) in sorted(scan.edges):
        body.append(f"  {re.sub(r'\W', '_', a)} --> {re.sub(r'\W', '_', b)}")
    body.append("```")
    readme = next((f for f in scan.texts if f.lower() == "readme.md"), None)
    if readme:
        heading = next(((i, ln) for i, ln in enumerate(scan.texts[readme].splitlines(), 1) if ln.startswith("#")), None)
        if heading:
            body += ["", "## Existing documentation", "",
                     f"- README titled `{heading[1].lstrip('# ').strip()}` {src(readme, heading[0])}"]
    return Generated(_fm("ARC-OVERVIEW", "architecture", "Architecture overview (generated)"), "\n".join(body) + "\n",
                     round(min(0.95, 0.5 + 0.15 * bool(scan.edges) + 0.1 * bool(scan.routes) + 0.1 * bool(readme)), 2))


def _modules(scan: RepoScan) -> list[Generated]:
    readme = "\n".join(t for f, t in scan.texts.items() if f.lower().endswith(".md"))
    out = []
    for mod, files in sorted(scan.modules.items()):
        body = [f"# Module {mod}", "", "## Files", ""]
        for f in files:
            body.append(f"- `{f}` {src(f, 1, _lines(scan, f))}")
        syms = [(f, s) for f in files for s in scan.symbols[f]]
        if syms:
            body += ["", "## Symbols", ""]
            body += [f"- `{s.name}` ({s.kind}) {src(f, s.start, s.end)}" for f, s in syms[:40]]
        deps = [(b, loc) for (a, b), loc in sorted(scan.edges.items()) if a == mod]
        users = [(a, loc) for (a, b), loc in sorted(scan.edges.items()) if b == mod]
        if deps:
            body += ["", "## Depends on", ""] + [f"- `{b}` {src(p, ln)}" for b, (p, ln) in deps]
        if users:
            body += ["", "## Used by", ""] + [f"- `{a}` {src(p, ln)}" for a, (p, ln) in users]
        churn, fan_in = scan.churn[mod], scan.fan_in[mod]
        confidence = 0.5 + 0.15 * bool(syms) + 0.15 * bool(deps or users) + 0.1 * (mod in readme)
        out.append(Generated(
            _fm(f"MOD-{safe_module_id(mod)}", "module", f"Module {mod} (generated)"), "\n".join(body) + "\n",
            round(min(0.95, confidence), 2),
            {"module": mod, "churn": churn, "fan_in": fan_in, "files": len(files), "priority": (churn + 1) * (fan_in + 1)},
        ))
    return out


def _find_line(text: str, needle: str) -> int:
    idx = text.find(needle)
    return text.count("\n", 0, idx) + 1 if idx >= 0 else 1


def _api_inventory(scan: RepoScan) -> Generated | None:
    bullets = [f"- `{m} {route}` {src(p, ln)}" for m, route, p, ln in scan.routes]
    for f in sorted(scan.files):
        text = scan.texts.get(f, "")
        if ext_of(f) in OPENAPI_EXT and _is_openapi(text):
            try:
                spec = yaml.safe_load(text)
            except yaml.YAMLError:
                continue
            for route, ops in ((spec or {}).get("paths") or {}).items():
                for method in (ops or {}) if isinstance(ops, dict) else ():
                    if method.lower() in ("get", "post", "put", "delete", "patch"):
                        bullets.append(f"- `{method.upper()} {route}` (OpenAPI) {src(f, _find_line(text, str(route)))}")
    if not bullets:
        return None
    return Generated(_fm("API-INVENTORY", "api", "API inventory (generated)"),
                     "# API inventory\n\n## Operations\n\n" + "\n".join(bullets) + "\n", round(min(0.9, 0.6 + 0.02 * len(bullets)), 2))


_ENTITY = re.compile(r"^class\s+(\w+)\((?:[\w.]*\.)?(?:BaseModel|Base|Model|Document|Entity)\)")
_TABLE = re.compile(r"create\s+table\s+(?:if\s+not\s+exists\s+)?[`\"]?(\w+)", re.I)


def _data_model(scan: RepoScan) -> Generated | None:
    bullets = []
    for f, text in sorted(scan.texts.items()):
        for i, line in enumerate(text.splitlines(), start=1):
            if ext_of(f) == ".sql" and (m := _TABLE.search(line)):
                bullets.append(f"- Table `{m.group(1)}` {src(f, i)}")
            elif ext_of(f) == ".py" and (m := _ENTITY.match(line)):
                bullets.append(f"- Entity `{m.group(1)}` {src(f, i)}")
    if not bullets:
        return None
    return Generated(_fm("DM-001", "data-model", "Data model (generated)"), "# Data model\n\n## Entities\n\n" + "\n".join(bullets) + "\n", 0.55)


def _conventions(scan: RepoScan) -> Generated | None:
    bullets = []
    for f in sorted(scan.files):
        name = f.rsplit("/", 1)[-1].lower()
        if name in CONFIG_NAMES:
            bullets.append(f"- Config file `{f}` {src(f, 1)}")
        if name == "package.json":
            try:
                scripts = (json.loads(scan.texts.get(f, "{}")).get("scripts") or {})
            except json.JSONDecodeError:
                scripts = {}
            for key, cmd in scripts.items():
                bullets.append(f"- npm script `{key}` runs `{cmd}` {src(f, _find_line(scan.texts[f], f'\"{key}\"'))}")
    if not bullets:
        return None
    return Generated(_fm("CONV-001", "conventions", "Conventions (generated)"), "# Conventions\n\n## Tooling\n\n" + "\n".join(bullets) + "\n", 0.6)


def _glossary(scan: RepoScan) -> Generated | None:
    bullets = []
    for f in sorted(scan.symbols):
        for s in scan.symbols[f]:
            if s.kind in ("class", "type") and len(bullets) < 50:
                bullets.append(f"- Term `{s.name}` is a {s.kind} {src(f, s.start, s.end)}")
    if not bullets:
        return None
    return Generated(_fm("GL-001", "glossary", "Glossary (generated)"), "# Glossary\n\n## Terms\n\n" + "\n".join(bullets) + "\n", 0.5)


def import_project(conn: Conn, ctx: Ctx, branch: str | None = None) -> dict[str, Any]:
    require(ctx, "import")
    proj, git = ingest.project_git(conn, ctx)
    branch = ingest.check_branch(branch or proj["default_branch"])
    ref = git.rev_parse(branch)
    if ref is None:
        raise ProdoxError("NOT_FOUND", f"branch {branch} not found")
    ingest.sync_project(conn, ctx, branch)  # the gap report and the skip check must see the repo's existing docs
    scan = scan_repo(git, branch)
    candidates = [g for g in (_architecture(scan, proj["name"]), _api_inventory(scan), _data_model(scan),
                              _conventions(scan), _glossary(scan)) if g] + _modules(scan)
    generated, skipped = [], []
    reader = ingest.GitSource(git, branch)
    review_required = bool(proj["require_human_approval"])
    status = "unverified" if review_required else "approved"
    provenance = {"actor_type": "importer", "actor": "prodox-importer", "note": "generated", "auto_approved": not review_required}
    with db.tx(conn):
        for g in candidates:
            existing = db.one(conn, "SELECT source FROM t_docs WHERE branch = ? AND doc_id = ? AND tombstoned = 0", (branch, g.fm["id"]))
            if existing and existing["source"] != "generated":
                skipped.append(g.fm["id"])
                continue
            ingest.store_doc(conn, ctx, branch, path=g.path, fm={**g.fm, "status": status}, body=g.body, source="generated", commit=ref,
                             reader=reader, provenance=provenance, confidence=g.confidence, meta=g.meta)
            generated.append(g.fm["id"])
        db.audit(conn, ctx, "import", branch, {"generated": generated, "skipped": skipped})
    return {"branch": branch, "files": len(scan.files), "modules": sorted(scan.modules),
            "symbols": sum(len(s) for s in scan.symbols.values()), "generated": generated, "skipped": skipped,
            "gap_report": gap_report(conn, ctx, branch), "review_queue": review_queue(conn, ctx, branch)}


def gap_report(conn: Conn, ctx: Ctx, branch: str | None = None, profile: str | None = None) -> dict[str, Any]:
    """Which documents the profile requires but only humans can supply (generated/agent docs do not count)."""
    require(ctx, "read")
    proj = auth.get_project(conn, ctx)
    branch = branch or proj["default_branch"]
    profile = profile or proj["profile"]
    required = list(GAP_TYPES["standard"])
    if profile in ("enterprise", "safety"):
        required += GAP_TYPES["enterprise"]
    if profile == "safety":
        required += GAP_TYPES["safety"]
    human = Counter(
        r["type"] for r in db.rows(
            conn,
            "SELECT type FROM t_docs WHERE branch = ? AND tombstoned = 0 AND blocked = 0 AND source != 'generated' "
            "AND status NOT IN ('unverified', 'agent_proposed', 'draft') AND trust NOT IN ('agent', 'generated')", (branch,))
    )
    files: list[str] = []
    if proj["repo_path"]:
        git = LocalGit(proj["repo_path"])
        if git.exists() and git.rev_parse(branch):
            files = git.ls_tree(branch)
    names = {f.lower() for f in files}
    has_api = bool(human["api"]) or any(re.search(r"(openapi|swagger)\.(ya?ml|json)$", f) for f in names) or \
        bool(db.one(conn, "SELECT 1 AS x FROM t_docs WHERE branch = ? AND doc_id = 'API-INVENTORY'", (branch,)))
    satisfied_by_file = {
        "changelog": any(re.search(r"(^|/)changelog(\.md)?$", f) for f in names),
        "conventions": any(f.rsplit("/", 1)[-1] in ("agents.md", "claude.md") for f in names),
    }
    items = []
    for t in required:
        if t == "api" and not has_api:
            continue
        present = human[t] > 0
        by = "document" if present else ("repository file" if satisfied_by_file.get(t) else None)
        items.append({"type": t, "label": GAP_LABELS[t], "present": by is not None, "satisfied_by": by})
    missing = [i["type"] for i in items if not i["present"]]
    return {"profile": profile, "branch": branch, "items": items, "missing": missing,
            "coverage": round(1 - len(missing) / len(items), 2) if items else 1.0}


def _proposed_title(content: str, fallback: str) -> str:
    """Title of a proposed new document, from its front matter."""
    try:
        fm, _ = parse(content)
    except FrontMatterError:
        return fallback
    title = fm.get("title")
    return title if isinstance(title, str) and title.strip() else fallback


def review_queue(conn: Conn, ctx: Ctx, branch: str | None = None) -> list[dict[str, Any]]:
    """Generated docs by (churn+1)*(fan_in+1), then agent proposals, then stale docs."""
    require(ctx, "read")
    branch = branch or auth.get_project(conn, ctx)["default_branch"]
    queue: list[dict[str, Any]] = []
    for r in db.rows(conn, "SELECT doc_id, title, status, trust, path, confidence, meta FROM t_docs WHERE branch = ? "
                           "AND tombstoned = 0 AND status IN ('unverified', 'agent_proposed')", (branch,)):
        meta = json.loads(r["meta"])
        queue.append({"kind": "doc", "id": r["doc_id"], "doc_id": r["doc_id"], "title": r["title"], "status": r["status"],
                      "trust": r["trust"], "path": r["path"], "confidence": r["confidence"], "reason": "unverified generated document",
                      "priority": meta.get("priority", 1)})
    queue.sort(key=lambda i: (-i["priority"], i["doc_id"]))
    for r in db.rows(conn, "SELECT p.id, p.doc_id, p.path, p.actor, p.actor_type, p.model, p.kind, p.created_at, p.content, d.title "
                           "FROM t_proposals p LEFT JOIN t_docs d ON d.branch = p.branch AND d.doc_id = p.doc_id AND d.tombstoned = 0 "
                           "WHERE p.state = 'pending' ORDER BY p.rid"):
        # Label by who proposed it: only agent proposals read as "Suggested by an AI agent".
        trust = "agent_proposed" if r["actor_type"] == "agent" else "in_review"
        queue.append({"kind": "proposal", "id": r["id"], "doc_id": r["doc_id"], "title": r["title"] or _proposed_title(r["content"], r["doc_id"]),
                      "status": trust, "trust": trust, "actor_type": r["actor_type"], "path": r["path"],
                      "reason": f"{r['kind']} proposed by {r['actor']}", "model": r["model"], "created_at": r["created_at"], "priority": 0})
    for r in db.rows(conn, "SELECT doc_id, title, status, trust, path FROM t_docs WHERE branch = ? AND stale = 1 AND tombstoned = 0 ORDER BY doc_id", (branch,)):
        queue.append({"kind": "doc", "id": r["doc_id"], "doc_id": r["doc_id"], "title": r["title"], "status": r["status"],
                      "trust": r["trust"], "path": r["path"], "reason": "linked code changed", "priority": 0})
    return queue


def impact(conn: Conn, tok: TokenRow, ctx: Ctx, doc_id: str) -> list[dict[str, str]]:
    """FR-20: docs in other projects the caller can read that depend on `<this project>:<doc_id>`."""
    require(ctx, "read")
    mine = auth.get_project(conn, ctx)
    target = f"{mine['name']}:{doc_id}"
    out: list[dict[str, str]] = []
    try:
        for p in auth.visible_projects(conn, tok):
            if p["id"] == ctx.project_id:
                continue
            db.set_tenant(conn, tok.org_id, p["id"])
            for r in db.rows(conn, "SELECT l.doc_id, d.title, d.path FROM t_links l JOIN t_docs d "
                                   "ON d.branch = l.branch AND d.doc_id = l.doc_id "
                                   "WHERE l.kind = 'depends_on' AND l.target = ? AND d.tombstoned = 0", (target,)):
                out.append({"project_id": p["id"], "project": p["name"], **r})
    finally:
        db.set_tenant(conn, ctx.org_id, ctx.project_id)
    return out

