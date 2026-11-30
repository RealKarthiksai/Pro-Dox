"""Symbol extraction: Python via `ast`, TS/JS/Go/Java via regex (MVP stand-in for tree-sitter/SCIP)."""
from __future__ import annotations

import ast
import re
from dataclasses import dataclass


@dataclass(frozen=True)
class Symbol:
    name: str
    kind: str  # function | class | method | type
    start: int  # 1-based, inclusive
    end: int


def _python_symbols(text: str) -> list[Symbol]:
    try:
        tree = ast.parse(text)
    except SyntaxError:
        return []
    out: list[Symbol] = []

    def start_of(node: ast.AST) -> int:
        decorators = getattr(node, "decorator_list", [])
        return min([node.lineno, *(d.lineno for d in decorators)])  # type: ignore[attr-defined]

    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            out.append(Symbol(node.name, "function", start_of(node), node.end_lineno or node.lineno))
        elif isinstance(node, ast.ClassDef):
            out.append(Symbol(node.name, "class", start_of(node), node.end_lineno or node.lineno))
            for child in node.body:
                if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    out.append(Symbol(f"{node.name}.{child.name}", "method", start_of(child), child.end_lineno or child.lineno))
    return out


_TS_PATTERNS = (
    (re.compile(r"^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*(\w+)"), "function"),
    (re.compile(r"^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+(\w+)"), "class"),
    (re.compile(r"^\s*(?:export\s+)?(?:const|let|var)\s+(\w+)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*(?::[^=]+)?=>"), "function"),
    (re.compile(r"^\s*(?:export\s+)?(?:interface|type|enum)\s+(\w+)"), "type"),
)
_GO_PATTERNS = (
    (re.compile(r"^func\s+(?:\([^)]*\)\s*)?(\w+)\s*\("), "function"),
    (re.compile(r"^type\s+(\w+)\s+(?:struct|interface)"), "type"),
)
_JAVA_PATTERNS = (
    (re.compile(r"^\s*(?:(?:public|protected|private|static|final|abstract)\s+)*(?:class|interface|enum|record)\s+(\w+)"), "class"),
    (re.compile(r"^\s*(?:public|protected|private)\s+(?:(?:static|final|synchronized|abstract)\s+)*[\w<>\[\],.? ]+?\s+(\w+)\s*\([^;{]*\)\s*(?:throws [\w, .]+)?\s*\{"), "method"),
)
_LANG_PATTERNS = {
    ".ts": _TS_PATTERNS, ".tsx": _TS_PATTERNS, ".js": _TS_PATTERNS, ".jsx": _TS_PATTERNS,
    ".mjs": _TS_PATTERNS, ".go": _GO_PATTERNS, ".java": _JAVA_PATTERNS,
}


def _brace_end(lines: list[str], start_idx: int) -> int:
    """1-based end line of a brace-delimited block starting at `start_idx` (0-based)."""
    depth, opened = 0, False
    for i in range(start_idx, len(lines)):
        stripped = re.sub(r"(\"(?:\\.|[^\"\\])*\"|'(?:\\.|[^'\\])*'|`[^`]*`)", "", lines[i])
        stripped = stripped.split("//", 1)[0]
        for ch in stripped:
            if ch == "{":
                depth += 1
                opened = True
            elif ch == "}":
                depth -= 1
        if opened and depth <= 0:
            return i + 1
        if not opened and stripped.rstrip().endswith(";"):
            return i + 1
    return start_idx + 1


def _regex_symbols(ext: str, text: str) -> list[Symbol]:
    patterns = _LANG_PATTERNS.get(ext)
    if not patterns:
        return []
    lines = text.splitlines()
    out: list[Symbol] = []
    for i, line in enumerate(lines):
        for pat, kind in patterns:
            m = pat.match(line)
            if m:
                out.append(Symbol(m.group(1), kind, i + 1, _brace_end(lines, i)))
                break
    return out


def ext_of(path: str) -> str:
    return "." + path.rsplit(".", 1)[-1].lower() if "." in path.rsplit("/", 1)[-1] else ""


def extract_symbols(path: str, text: str) -> list[Symbol]:
    ext = ext_of(path)
    return _python_symbols(text) if ext == ".py" else _regex_symbols(ext, text)


def find_symbol(path: str, text: str, name: str) -> Symbol | None:
    return next((s for s in extract_symbols(path, text) if s.name == name), None)


def symbol_source(path: str, text: str, name: str) -> str | None:
    sym = find_symbol(path, text, name)
    if sym is None:
        return None
    return "\n".join(text.splitlines()[sym.start - 1:sym.end])
