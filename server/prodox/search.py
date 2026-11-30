"""Chunking, embedders and hybrid search (BM25 + dense, fused by RRF).

The index is an in-process stand-in for Qdrant. It is loaded only through the
tenant views `t_chunks` / `t_docs` and every row is post-checked against the
caller's tenant, so a bug in one layer cannot leak another tenant's chunks.
"""
from __future__ import annotations

import hashlib
import json
import logging
import math
import re
import threading
from collections import Counter, OrderedDict
from dataclasses import dataclass, field, fields
from functools import lru_cache
from typing import Any, Iterator, Protocol

import numpy as np

from . import db, providers
from .auth import Ctx
from .config import Settings
from .db import Conn
from .schema import DATA_NOTE, redact_injection, scan_injection

log = logging.getLogger("prodox.search")

MAX_CHUNK_CHARS = 1200
RRF_K = 60
CANDIDATES = 50
BM25_K1, BM25_B = 1.5, 0.75
EXACT_ID_RE = re.compile(r"\b[A-Z]+-\d+\b")
_TOKEN_RE = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
STATUS_BOOST = {"approved": 1.25, "in_review": 1.0, "agent_proposed": 0.8, "unverified": 0.8}
STALE_BOOST = 0.7
STOPWORDS = frozenset(
    "a an the of to in on for and or is are was were be by with as at it this that these those from what which who how "
    "when where why do does did can could should would will shall must not no yes".split()
)
CROSS_ENCODER_MODEL = "Xenova/ms-marco-MiniLM-L-6-v2"


def tokenize(text: str) -> list[str]:
    """Lower-cased tokens; hyphenated IDs also contribute their parts (`req-104` -> req-104, req, 104)."""
    out: list[str] = []
    for tok in _TOKEN_RE.findall(text.lower()):
        out.append(tok)
        if "-" in tok:
            out.extend(tok.split("-"))
    return out


# ---- chunking ---------------------------------------------------------------

@dataclass
class Chunk:
    heading: str
    content: str
    text: str  # contextual-retrieval prefix + content
    level: int = 0  # markdown level of the section heading, 0 before the first heading
    code_langs: list[str] = field(default_factory=list)  # fence info strings seen in the content
    sha: str = field(default="")

    def __post_init__(self) -> None:
        self.sha = hashlib.sha256(self.text.encode("utf-8")).hexdigest()


_HEADING_RE = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")
_FENCE_LANG_RE = re.compile(r"^[ \t]*```+[ \t]*([\w+#.-]+)", re.MULTILINE)


def code_langs(text: str) -> list[str]:
    return list(dict.fromkeys(m.lower() for m in _FENCE_LANG_RE.findall(text)))


def slug(heading: str) -> str:
    """GitHub-style anchor: lower-case, punctuation dropped (hyphens kept), spaces to hyphens."""
    return re.sub(r"[^\w\- ]", "", heading.lower()).strip().replace(" ", "-")


def _scan(body: str) -> Iterator[tuple[int, list[str], str]]:
    """Fence-aware line scan: (level, heading titles root-first, line). level > 0 marks a heading line."""
    stack: list[tuple[int, str]] = []
    in_fence = False
    for line in body.splitlines():
        if line.lstrip().startswith("```"):
            in_fence = not in_fence
        m = None if in_fence else _HEADING_RE.match(line)
        level = 0
        if m:
            level = len(m.group(1))
            stack = [(lv, t) for lv, t in stack if lv < level] + [(level, m.group(2))]
        yield level, [t for _, t in stack], line


def outline(body: str) -> list[dict[str, Any]]:
    return [
        {"level": level, "title": path[-1], "anchor": slug(path[-1]), "path": path}
        for level, path, _ in _scan(body) if level
    ]


def _split_long(paragraph: str) -> list[str]:
    if len(paragraph) <= MAX_CHUNK_CHARS:
        return [paragraph]
    parts, cur = [], ""
    for sentence in re.split(r"(?<=[.!?])\s+", paragraph):
        while len(sentence) > MAX_CHUNK_CHARS:
            if cur:
                parts.append(cur)
                cur = ""
            parts.append(sentence[:MAX_CHUNK_CHARS])
            sentence = sentence[MAX_CHUNK_CHARS:]
        if cur and len(cur) + len(sentence) + 1 > MAX_CHUNK_CHARS:
            parts.append(cur)
            cur = sentence
        else:
            cur = f"{cur} {sentence}".strip()
    if cur:
        parts.append(cur)
    return parts


def chunk_doc(doc_id: str, title: str, body: str) -> list[Chunk]:
    sections: list[tuple[str, int, list[str]]] = [("", 0, [])]
    for level, path, line in _scan(body):
        if level:
            sections.append((" > ".join(path), level, []))
        else:
            sections[-1][2].append(line)
    chunks: list[Chunk] = []
    for heading, level, lines in sections:
        paragraphs = [p.strip() for p in re.split(r"\n\s*\n", "\n".join(lines)) if p.strip()]
        pieces = [piece for p in paragraphs for piece in _split_long(p)]
        groups, cur = [], ""
        for piece in pieces:
            if cur and len(cur) + len(piece) + 2 > MAX_CHUNK_CHARS:
                groups.append(cur)
                cur = piece
            else:
                cur = f"{cur}\n\n{piece}" if cur else piece
        if cur:
            groups.append(cur)
        prefix = f"{doc_id} {title}" + (f" > {heading}" if heading else "") + "\n"
        chunks += [Chunk(heading, g, prefix + g, level, code_langs(g)) for g in groups]
    if not chunks:
        chunks = [Chunk("", "", f"{doc_id} {title}\n")]
    return chunks


# ---- embedders --------------------------------------------------------------

class Embedder(Protocol):
    name: str
    dim: int
    min_score: float

    def embed(self, texts: list[str]) -> np.ndarray: ...


@lru_cache(maxsize=262144)
def _feature(feature: str) -> tuple[int, float]:
    h = int.from_bytes(hashlib.blake2b(feature.encode("utf-8"), digest_size=8).digest(), "big")
    return h % HashEmbedder.dim, 1.0 if (h >> 63) & 1 else -1.0


class HashEmbedder:
    """Feature hashing: word tokens + character 3-grams -> 512 signed dims, L2-normalised."""

    name = "hash-512"
    dim = 512
    min_score = 0.3  # cosine floor: below it a dense hit is noise

    def embed(self, texts: list[str]) -> np.ndarray:
        out = np.zeros((len(texts), self.dim), dtype=np.float32)
        for row, text in enumerate(texts):
            for word in re.findall(r"[a-z0-9]+", text.lower()):
                idx, sign = _feature(word)
                out[row, idx] += sign
                padded = f"#{word}#"
                for i in range(len(padded) - 2):
                    idx, sign = _feature(padded[i:i + 3])
                    out[row, idx] += 0.3 * sign
            norm = float(np.linalg.norm(out[row]))
            if norm > 0:
                out[row] /= norm
        return out


class FastEmbedder:
    name = "bge-small-en-v1.5"
    dim = 384
    min_score = 0.5

    def __init__(self) -> None:
        from fastembed import TextEmbedding  # optional extra: `uv sync --extra embed`

        self._model = TextEmbedding(model_name="BAAI/bge-small-en-v1.5")

    def embed(self, texts: list[str]) -> np.ndarray:
        vecs = np.array(list(self._model.embed(texts)), dtype=np.float32)
        norms = np.linalg.norm(vecs, axis=1, keepdims=True)
        return vecs / np.where(norms == 0, 1, norms)


class OllamaEmbedder:
    """Local embeddings through Ollama's /api/embed; opt-in with PRODOX_EMBEDDER=ollama."""

    min_score = 0.5  # unmeasured default, like FastEmbedder
    BATCH = 64

    def __init__(self, url: str, model: str) -> None:
        self._url = url.rstrip("/")
        self._model = model
        self.name = f"ollama:{model}"
        self.dim = self._embed_batch(["dimension probe"]).shape[1]

    def _embed_batch(self, texts: list[str]) -> np.ndarray:
        resp = providers.http_json(f"{self._url}/api/embed", {"model": self._model, "input": texts})
        vecs = np.array(resp["embeddings"], dtype=np.float32)
        norms = np.linalg.norm(vecs, axis=1, keepdims=True)
        return vecs / np.where(norms == 0, 1, norms)

    def embed(self, texts: list[str]) -> np.ndarray:
        if not texts:
            return np.zeros((0, self.dim), dtype=np.float32)
        return np.vstack([self._embed_batch(texts[i:i + self.BATCH]) for i in range(0, len(texts), self.BATCH)])


_embedders: dict[str, Embedder] = {}
_embedder_lock = threading.Lock()


EMBED_ERRORS = (OSError, ValueError, KeyError)  # a backend that stops answering (Ollama down, bad payload)


def _make_embedder(name: str) -> Embedder:
    if name == "fastembed":
        return FastEmbedder()
    if name == "ollama":
        settings = Settings.from_env()
        try:
            return OllamaEmbedder(settings.ollama_url, settings.embed_model)
        except EMBED_ERRORS as exc:
            log.warning("Ollama embedder unavailable (%s); falling back to the hash embedder", type(exc).__name__)
    return HashEmbedder()


def get_embedder(name: str = "hash") -> Embedder:
    with _embedder_lock:
        if name not in _embedders:
            _embedders[name] = _make_embedder(name)
        return _embedders[name]


def _demote(name: str, exc: Exception) -> None:
    """Swap a failing embedder for the hash one (which never raises) so indexing keeps working."""
    with _embedder_lock:
        if isinstance(_embedders.get(name), HashEmbedder):
            return  # another thread already demoted it
        log.warning("embedder %r failed (%s); falling back to the hash embedder", name, type(exc).__name__)
        _embedders[name] = HashEmbedder()


def hashed_cosine(a: str, b: str) -> float:
    emb = get_embedder("hash")
    va, vb = emb.embed([a, b])
    return float(va @ vb)


# ---- chunk storage ----------------------------------------------------------

def write_chunks(conn: Conn, org: str, project: str, branch: str, doc_id: str, title: str, body: str) -> int:
    """Replace a doc's chunks; embeddings are reused when a chunk's sha is unchanged. Returns re-embedded count."""
    embedder = get_embedder(conn.settings.embedder)
    new = chunk_doc(doc_id, title, body)
    key = (org, project, branch, doc_id)
    cached = {
        r["sha"]: r["embedding"]
        for r in conn.execute(
            "SELECT sha, embedding FROM chunks WHERE org_id=? AND project_id=? AND branch=? AND doc_id=? AND emb_model=?",
            (*key, embedder.name),
        )
    }
    todo = [c for c in new if c.sha not in cached]
    try:
        vectors = embedder.embed([c.text for c in todo]) if todo else np.zeros((0, embedder.dim), np.float32)
    except EMBED_ERRORS as exc:
        if isinstance(embedder, HashEmbedder):
            raise
        _demote(conn.settings.embedder, exc)
        return write_chunks(conn, org, project, branch, doc_id, title, body)
    fresh = {c.sha: vectors[i].astype(np.float32).tobytes() for i, c in enumerate(todo)}
    conn.execute("DELETE FROM chunks WHERE org_id=? AND project_id=? AND branch=? AND doc_id=?", key)
    conn.executemany(
        "INSERT INTO chunks(org_id, project_id, branch, doc_id, ord, heading, text, sha, embedding, emb_model, suspicious) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        [
            (*key[:3], doc_id, i, c.heading, c.text, c.sha, cached.get(c.sha) or fresh[c.sha], embedder.name,
             1 if scan_injection(c.content) else 0)
            for i, c in enumerate(new)
        ],
    )
    return len(todo)


def delete_chunks(conn: Conn, org: str, project: str, branch: str, doc_id: str) -> None:
    conn.execute(
        "DELETE FROM chunks WHERE org_id=? AND project_id=? AND branch=? AND doc_id=?", (org, project, branch, doc_id)
    )


# ---- index ------------------------------------------------------------------

class Index:
    def __init__(self, metas: list[dict[str, Any]], matrix: np.ndarray):
        self.metas = metas
        self.matrix = matrix
        self.postings: dict[str, list[tuple[int, int]]] = {}
        self.dl = np.zeros(len(metas), dtype=np.float32)
        self.doc_chunks: dict[str, list[int]] = {}  # doc -> chunk indexes in document order
        # doc -> heading path (every prefix of every chunk's path, document order) -> ord of the first chunk at or under it
        self.headings: dict[str, dict[tuple[str, ...], int]] = {}
        for i, meta in enumerate(metas):
            self.doc_chunks.setdefault(meta["doc_id"], []).append(i)
            path = _path_of(meta)
            doc_headings = self.headings.setdefault(meta["doc_id"], {})
            for depth in range(1, len(path) + 1):
                doc_headings.setdefault(path[:depth], meta["ord"])
            counts = Counter(tokenize(meta["text"]))
            self.dl[i] = sum(counts.values())
            for tok, tf in counts.items():
                self.postings.setdefault(tok, []).append((i, tf))
        self.avgdl = float(self.dl.mean()) if len(metas) else 1.0

    def bm25(self, query_tokens: list[str]) -> np.ndarray:
        scores = np.zeros(len(self.metas), dtype=np.float32)
        n = len(self.metas)
        for tok in set(query_tokens):
            plist = self.postings.get(tok)
            if not plist:
                continue
            idf = math.log(1 + (n - len(plist) + 0.5) / (len(plist) + 0.5))
            for i, tf in plist:
                norm = tf + BM25_K1 * (1 - BM25_B + BM25_B * float(self.dl[i]) / self.avgdl)
                scores[i] += idf * tf * (BM25_K1 + 1) / norm
        return scores


_META_SKIP = ("embedding", "c_org", "c_project", "d_org", "d_project", "emb_model", "fm")


def _path_of(meta: dict[str, Any]) -> tuple[str, ...]:
    return tuple(meta["heading"].split(" > ")) if meta["heading"] else ()


def _as_list(fm: dict[str, Any], *keys: str) -> list[str]:
    out: list[str] = []
    for key in keys:
        value = fm.get(key)
        out += [str(v).strip().lower() for v in (value if isinstance(value, list) else [value]) if v not in (None, "")]
    return out


def _facets(row: Any) -> dict[str, Any]:
    """Front-matter facets, computed once per index load (never per query)."""
    fm = json.loads(row["fm"] or "{}")
    return {
        "type": (row["type"] or "").lower(), "owner": (row["owner"] or "").lower(),
        "tags": _as_list(fm, "tags"), "audience": _as_list(fm, "audience"),
        "language": str(fm.get("language") or "en").lower(), "version": _as_list(fm, "version", "versions"),
    }


@dataclass
class SearchFilters:
    """Optional facets, ANDed together; a list facet matches when any listed value is present."""

    type: str | None = None
    path_prefix: str | None = None
    owner: str | None = None
    tags: list[str] | None = None
    audience: list[str] | None = None
    language: str | None = None  # front-matter language OR a code-fence language in the chunk
    version: list[str] | None = None  # product version(s) in the doc's front matter

    def __post_init__(self) -> None:
        for name in ("type", "owner", "language"):
            setattr(self, name, (getattr(self, name) or "").strip().lower() or None)
        self.path_prefix = (self.path_prefix or "").strip() or None
        for name in ("tags", "audience", "version"):
            raw = getattr(self, name) or []
            vals = [str(v).strip().lower() for v in ([raw] if isinstance(raw, str) else raw) if str(v).strip()]
            setattr(self, name, vals or None)

    @property
    def active(self) -> bool:
        return any(getattr(self, f.name) for f in fields(self))


def _facet_ok(meta: dict[str, Any], f: SearchFilters) -> bool:
    fa = meta["facets"]
    return (
        (f.type is None or fa["type"] == f.type)
        and (f.owner is None or fa["owner"] == f.owner)
        and (f.path_prefix is None or meta["path"].startswith(f.path_prefix))
        and (f.tags is None or not set(f.tags).isdisjoint(fa["tags"]))
        and (f.audience is None or not set(f.audience).isdisjoint(fa["audience"]))
        and (f.version is None or not set(f.version).isdisjoint(fa["version"]))
        and (f.language is None or f.language == fa["language"] or f.language in meta["code_langs"])
    )


_cache: "OrderedDict[tuple[str, str, str], tuple[int, str, Index]]" = OrderedDict()
_cache_lock = threading.Lock()
_CACHE_MAX = 64


def _load_index(conn: Conn, ctx: Ctx, branch: str) -> Index:
    embedder = get_embedder(conn.settings.embedder)
    ver_row = db.one(conn, "SELECT version FROM t_index_versions WHERE branch = ?", (branch,))
    version = ver_row["version"] if ver_row else 0
    key = (ctx.org_id, ctx.project_id or "", branch)
    with _cache_lock:
        hit = _cache.get(key)
        if hit and hit[0] == version and hit[1] == embedder.name:
            _cache.move_to_end(key)
            return hit[2]
    rows = conn.execute(
        "SELECT c.org_id AS c_org, c.project_id AS c_project, d.org_id AS d_org, d.project_id AS d_project, "
        "c.id, c.doc_id, c.ord, c.heading, c.text, c.embedding, c.emb_model, c.suspicious, d.title, d.status, d.trust, "
        "d.stale, d.path, d.updated_at, d.commit_sha, d.type, d.owner, d.fm "
        "FROM t_chunks c JOIN t_docs d ON d.branch = c.branch AND d.doc_id = c.doc_id "
        "WHERE c.branch = ? AND d.tombstoned = 0 AND d.blocked = 0 ORDER BY c.id",
        (branch,),
    ).fetchall()
    metas: list[dict[str, Any]] = []
    vecs: list[np.ndarray] = []
    for r in rows:
        if (r["c_org"], r["c_project"], r["d_org"], r["d_project"]) != (ctx.org_id, ctx.project_id) * 2:
            raise RuntimeError("tenant isolation breach while loading the search index")
        if r["emb_model"] != embedder.name:
            continue  # stale embeddings from another embedder: re-sync to rebuild
        meta = {k: r[k] for k in r.keys() if k not in _META_SKIP}
        meta["facets"] = _facets(r)
        meta["code_langs"] = code_langs(r["text"])
        metas.append(meta)
        vecs.append(np.frombuffer(r["embedding"], dtype=np.float32))
    matrix = np.vstack(vecs) if vecs else np.zeros((0, embedder.dim), dtype=np.float32)
    index = Index(metas, matrix)
    with _cache_lock:
        _cache[key] = (version, embedder.name, index)
        _cache.move_to_end(key)
        while len(_cache) > _CACHE_MAX:
            _cache.popitem(last=False)
    return index


def _allowed(meta: dict[str, Any], include_drafts: bool, include_history: bool) -> bool:
    status = meta["status"]
    if status == "draft" and not include_drafts:
        return False
    if status in ("superseded", "deprecated") and not include_history:
        return False
    return True


_LIST_MARKER = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+")


def _snippet(content: str, query_tokens: set[str], limit: int = 240) -> str:
    lines = [_LIST_MARKER.sub("", line).strip() for line in content.splitlines()]
    sentences = [s for line in lines if line and not line.startswith("#") for s in re.split(r"(?<=[.!?])\s+", line) if s]
    if not sentences:  # heading-only chunk: the heading text is all there is
        sentences = [line.lstrip("# ") for line in lines if line.lstrip("# ")]
    best = next((s for s in sentences if query_tokens & set(tokenize(s))), sentences[0] if sentences else "")
    return best[:limit]


def _rank(scores: np.ndarray, mask: np.ndarray, floor: float) -> list[int]:
    idx = np.where(mask & (scores > floor))[0]
    if idx.size == 0:
        return []
    order = idx[np.argsort(-scores[idx], kind="stable")]
    return order[:CANDIDATES].tolist()


def approx_tokens(text: str) -> int:
    return max(1, len(text) // 4)


def _content_of(meta: dict[str, Any]) -> str:
    text = meta["text"]
    return text.split("\n", 1)[1] if "\n" in text else ""


# ---- reranking --------------------------------------------------------------

_cross_encoders: dict[str, Any] = {}
_cross_encoder_lock = threading.Lock()


def _cross_encoder() -> Any | None:
    """The opt-in fastembed cross-encoder, or None (logged once) when it cannot be imported or downloaded."""
    with _cross_encoder_lock:
        if "model" not in _cross_encoders:
            try:
                from fastembed.rerank.cross_encoder import TextCrossEncoder  # optional extra: `uv sync --extra embed`

                _cross_encoders["model"] = TextCrossEncoder(model_name=CROSS_ENCODER_MODEL)
            except Exception as exc:  # ImportError, download or runtime failure: the heuristic takes over
                log.warning("cross-encoder reranker unavailable (%s); using the heuristic reranker", type(exc).__name__)
                _cross_encoders["model"] = None
        return _cross_encoders["model"]


def _cross_encoder_factors(q: str, metas: list[dict[str, Any]]) -> list[float] | None:
    model = _cross_encoder()
    if model is None:
        return None
    try:
        logits = [float(x) for x in model.rerank(q, [m["text"] for m in metas])]
    except Exception as exc:  # a model that fails mid-query must not fail the search
        log.warning("cross-encoder rerank failed (%s); using the heuristic reranker", type(exc).__name__)
        return None
    return [1.0 + 1.8 / (1.0 + math.exp(-max(-30.0, min(30.0, x)))) for x in logits]


def _overlap(terms: set[str], text: str) -> float:
    return len(terms & set(tokenize(text))) / len(terms)


def _heuristic_factors(q: str, metas: list[dict[str, Any]]) -> list[float]:
    terms = {t for t in tokenize(q) if t not in STOPWORDS}
    exact = {m.lower() for m in EXACT_ID_RE.findall(q)} | {t for span in re.findall(r"`([^`]+)`", q) for t in tokenize(span)}
    if not terms:
        return [1.0] * len(metas)
    out = []
    for meta in metas:
        content = set(tokenize(meta["text"]))  # prefix included: it carries the title and heading path
        out.append(
            1.0 + 0.6 * len(terms & content) / len(terms) + 0.4 * _overlap(terms, meta["heading"])
            + 0.3 * _overlap(terms, meta["title"]) + (0.5 if exact & content else 0.0)
        )
    return out


def rerank(q: str, candidates: list[tuple[int, float]], metas: list[dict[str, Any]], mode: str) -> list[float]:
    """New scores for `candidates` ((chunk index, fused score) pairs), same order. Only the factor differs per mode."""
    if mode == "none" or not candidates:
        return [score for _, score in candidates]
    chosen = [metas[i] for i, _ in candidates]
    factors = _cross_encoder_factors(q, chosen) if mode == "cross-encoder" else None
    if factors is None:
        factors = _heuristic_factors(q, chosen)
    return [score * factor for (_, score), factor in zip(candidates, factors)]


# ---- results ----------------------------------------------------------------

def _children(headings: dict[tuple[str, ...], int], path: tuple[str, ...]) -> list[str]:
    return [p[-1] for p in headings if len(p) == len(path) + 1 and p[: len(path)] == path]


def _structure(index: Index, meta: dict[str, Any]) -> dict[str, Any]:
    path = _path_of(meta)
    headings = index.headings[meta["doc_id"]]
    parent = {"heading": path[-2], "anchor": slug(path[-2])} if len(path) > 1 else None
    return {
        "heading_path": list(path), "anchor": slug(path[-1]) if path else "", "level": len(path),
        "section_ord": headings.get(path, meta["ord"]), "parent": parent, "children": _children(headings, path),
    }


def _cite(meta: dict[str, Any], path: tuple[str, ...]) -> str:
    where = f" §{' > '.join(path)}" if path else ""
    anchor = f"#{slug(path[-1])}" if path else ""
    return f"{meta['doc_id']}{where} ({meta['path']}{anchor}@{(meta['commit_sha'] or '')[:7]})"


def _links_for(conn: Conn, branch: str, doc_ids: list[str]) -> dict[str, list[dict[str, str]]]:
    out: dict[str, list[dict[str, str]]] = {d: [] for d in doc_ids}
    if doc_ids:
        marks = ",".join("?" * len(doc_ids))
        for r in db.rows(conn, f"SELECT doc_id, kind, target FROM t_links WHERE branch = ? AND doc_id IN ({marks}) ORDER BY id",
                         (branch, *doc_ids)):
            if r["kind"] == "code" or ":" not in r["target"]:  # `project:DOC` targets name another project: not ours to reveal
                out[r["doc_id"]].append({"kind": r["kind"], "target": r["target"]})
    return out


def search(
    conn: Conn, ctx: Ctx, q: str, branch: str = "main", k: int = 8,
    include_drafts: bool = False, include_history: bool = False,
    filters: SearchFilters | None = None, rerank_mode: str | None = None, explain: bool = False,
) -> list[dict[str, Any]]:
    index = _load_index(conn, ctx, branch)
    if not index.metas or not q.strip():
        return []
    include_drafts = include_drafts and ctx.actor_type == "human"  # agents never see drafts
    mask = np.array([_allowed(m, include_drafts, include_history) for m in index.metas], dtype=bool)
    if filters is not None and filters.active:
        mask &= np.array([_facet_ok(m, filters) for m in index.metas], dtype=bool)
    if not mask.any():
        return []
    q_tokens = tokenize(q)
    embedder = get_embedder(conn.settings.embedder)
    try:
        dense = index.matrix @ embedder.embed([q])[0]
    except EMBED_ERRORS as exc:
        log.warning("query embedding failed (%s); ranking with BM25 only", type(exc).__name__)
        dense = np.zeros(len(index.metas), np.float32)
    fused: dict[int, float] = {}
    ranks: tuple[dict[int, int], dict[int, int]] = ({}, {})  # per-list rank of each chunk, for explain
    for list_idx, (scores, floor) in enumerate(((index.bm25(q_tokens), 0.0), (dense, embedder.min_score))):
        for rank, i in enumerate(_rank(scores, mask, floor), start=1):
            ranks[list_idx][i] = rank
            fused[i] = fused.get(i, 0.0) + 1.0 / (RRF_K + rank)

    top = sorted(fused.items(), key=lambda kv: -kv[1])[:CANDIDATES]
    top_ids = {i for i, _ in top}
    fused.update(zip((i for i, _ in top), rerank(q, top, index.metas, rerank_mode or conn.settings.reranker)))

    best: dict[str, tuple[float, int]] = {}
    boosts: dict[int, float] = {}
    for i, score in fused.items():
        meta = index.metas[i]
        boost = STATUS_BOOST.get(meta["status"], 1.0)
        if meta["trust"] in ("agent_proposed", "unverified"):
            boost = min(boost, STATUS_BOOST["agent_proposed"])
        if meta["stale"]:
            boost *= STALE_BOOST
        final = score * boost
        boosts[i] = boost
        cur = best.get(meta["doc_id"])
        if cur is None or final > cur[0]:
            best[meta["doc_id"]] = (final, i)

    ordered = sorted(best.items(), key=lambda kv: -kv[1][0])
    exact = [m for m in EXACT_ID_RE.findall(q)]
    for doc_id in reversed(exact):  # T2-06: an exact ID in the query always ranks first
        if doc_id in best:
            ordered.insert(0, ordered.pop(next(n for n, (d, _) in enumerate(ordered) if d == doc_id)))
        else:
            first = next((i for i, m in enumerate(index.metas) if m["doc_id"] == doc_id and mask[i]), None)
            if first is not None:
                ordered.insert(0, (doc_id, (1.0, first)))

    qset = set(q_tokens)
    page = ordered[:k]
    links = _links_for(conn, branch, [doc_id for doc_id, _ in page])
    results = []
    for doc_id, (score, i) in page:
        meta = index.metas[i]
        content = _content_of(meta)
        flags = []
        if meta["suspicious"]:
            flags.append("suspicious")
            content = redact_injection(content)
        results.append({
            "doc_id": doc_id, "title": meta["title"], "heading": meta["heading"],
            "snippet": _snippet(content, qset), "path": meta["path"], "status": meta["status"],
            "trust": meta["trust"], "stale": bool(meta["stale"]), "updated_at": meta["updated_at"],
            "commit": meta["commit_sha"], "score": round(float(score), 6), "flags": flags,
            **_structure(index, meta), "links": links[doc_id], "cite": _cite(meta, _path_of(meta)),
        })
        if explain:
            results[-1]["why"] = {
                "keyword_rank": ranks[0].get(i), "meaning_rank": ranks[1].get(i), "reranked": i in top_ids,
                "trust_boost": round(boosts.get(i, 1.0), 3), "exact_id": doc_id in exact,
            }
    return results


def section_pack(
    conn: Conn, ctx: Ctx, q: str, branch: str = "main", k: int = 6, budget_tokens: int = 3000,
    filters: SearchFilters | None = None,
) -> dict[str, Any]:
    """Cited, hierarchy-aware context: each hit's whole section plus parent, siblings, outline and links, within a budget."""
    hits = search(conn, ctx, q, branch, k, filters=filters)
    index = _load_index(conn, ctx, branch)
    items: list[dict[str, Any]] = []
    omitted: list[str] = []
    used = 0
    for hit in hits:
        doc_id, heading, path = hit["doc_id"], hit["heading"], tuple(hit["heading_path"])
        headings = index.headings[doc_id]
        sections = [_content_of(index.metas[i]) for i in index.doc_chunks[doc_id] if index.metas[i]["heading"] == heading]
        text = "\n\n".join(sections)
        flags = ["suspicious"] if scan_injection(text) else []
        text = redact_injection(text)
        parent = None
        if hit["parent"]:
            parent_heading = " > ".join(path[:-1])
            first = next((_content_of(index.metas[i]) for i in index.doc_chunks[doc_id] if index.metas[i]["heading"] == parent_heading), "")
            parent = {**hit["parent"], "summary": redact_injection(_snippet(first, set()))}
        siblings = [t for t in _children(headings, path[:-1]) if t != path[-1]] if path else []
        outline_titles = [p[-1] for p in headings]
        extras = " ".join([parent["summary"] if parent else "", *siblings, *outline_titles])
        extras_tokens = approx_tokens(extras)
        truncated = False
        remaining = budget_tokens - used
        if approx_tokens(text) + extras_tokens > remaining:
            if remaining < 100:
                omitted.append(doc_id)
                continue
            text, truncated = text[: max(0, (remaining - extras_tokens - 1) * 4)].rstrip() + " ...", True
        tokens = approx_tokens(text) + extras_tokens
        used += tokens
        items.append({
            "n": len(items) + 1, "doc_id": doc_id, "title": hit["title"], "heading_path": hit["heading_path"],
            "anchor": hit["anchor"], "cite": hit["cite"], "path": hit["path"], "status": hit["status"],
            "trust": hit["trust"], "updated_at": hit["updated_at"], "text": text, "parent": parent,
            "siblings": siblings, "outline": outline_titles, "links": hit["links"], "flags": flags,
            "truncated": truncated, "tokens": tokens,
        })
    citations = [{k: item[k] for k in ("n", "doc_id", "title", "cite", "path", "status", "trust", "updated_at")} for item in items]
    return {"query": q, "branch": branch, "items": items, "citations": citations, "used_tokens": used,
            "omitted": omitted, "note": DATA_NOTE}
