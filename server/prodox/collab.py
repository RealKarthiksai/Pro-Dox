"""Live co-editing (plan D-11, ADR-003): Yjs rooms over the y-websocket protocol, saved through the proposal path.

One room per (org, project, branch, doc). Only people who may propose join; agents keep using `propose_change`.
A room's text starts from a deterministic seed of the committed doc, so a client that reconnects to a reseeded room
at the same version merges without duplicating text. Commits that land while a room is open (agent proposals,
approvals of the room's own proposals, Git syncs) are merged into the room by a poller.

Installed by `prodox serve` through `install(app, settings)`; a bare `uvicorn prodox.api:app` runs without co-editing.
pycrdt Docs are bound to the thread that made them, so every Doc is touched only in the event loop; DB work runs in
worker threads.
"""
from __future__ import annotations

import asyncio
import base64
import contextlib
import difflib
import hashlib
import hmac
import json
import logging
import secrets
from contextlib import asynccontextmanager
from dataclasses import dataclass
from functools import partial
from itertools import accumulate
from typing import Any, Callable
from urllib.parse import quote

import anyio
from fastapi import APIRouter, Depends, FastAPI, Request, WebSocket
from pycrdt import Doc, Text
from pycrdt.websocket import WebsocketServer, YRoom, exception_logger
from pydantic import BaseModel, Field
from starlette.websockets import WebSocketDisconnect, WebSocketState

from . import agents, auth, db, ingest
from .api import Branch
from .auth import Ctx, get_conn, project_ctx
from .config import Settings
from .db import Conn
from .errors import ProdoxError
from .schema import FrontMatterError, doc_text, parse_doc

log = logging.getLogger("prodox.collab")

TICKET_TTL_SECONDS = 600.0
POLL_SECONDS = 1.0
MAX_PENDING_SNAPSHOTS = 20
# Above this many character pairs a changed block is replaced whole instead of diffed char by char.
MAX_CHAR_DIFF_CELLS = 4_000_000
CLOSE_BAD_TICKET, CLOSE_FORBIDDEN, CLOSE_NOT_FOUND, CLOSE_STALE = 4401, 4403, 4404, 4409


def _probe_index_unit() -> Callable[[str], int]:
    """yrs measures Text in its own offset unit; diff indices (code points) are converted to it per character."""
    probe = Doc()
    probe["probe"] = text = Text("é😀")
    units: dict[int, Callable[[str], int]] = {
        6: lambda c: len(c.encode("utf-8")),
        3: lambda c: len(c.encode("utf-16-le")) // 2,
        2: lambda c: 1,
    }
    if len(text) not in units:
        raise RuntimeError(f"unexpected pycrdt Text length {len(text)} for the index-unit probe")
    return units[len(text)]


_CHAR_UNITS = _probe_index_unit()

Edit = tuple[int, int, str]  # replace old[start:end] (code points) with the string


def text_edits(old: str, new: str) -> list[Edit]:
    """Ascending, non-overlapping edits turning `old` into `new`: a line diff, then a char diff inside changed blocks."""
    a, b = old.splitlines(True), new.splitlines(True)
    a_off, b_off = list(accumulate(map(len, a), initial=0)), list(accumulate(map(len, b), initial=0))
    edits: list[Edit] = []
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
        if tag == "equal":
            continue
        x0, x1, y0, y1 = a_off[i1], a_off[i2], b_off[j1], b_off[j2]
        if tag != "replace" or (x1 - x0) * (y1 - y0) > MAX_CHAR_DIFF_CELLS:
            edits.append((x0, x1, new[y0:y1]))
            continue
        sa, sb = old[x0:x1], new[y0:y1]
        for t2, k1, k2, l1, l2 in difflib.SequenceMatcher(None, sa, sb, autojunk=False).get_opcodes():
            if t2 != "equal":
                edits.append((x0 + k1, x0 + k2, sb[l1:l2]))
    return edits


def apply_edits(doc: Doc, text: Text, old: str, edits: list[Edit]) -> None:
    """Applies `text_edits(old, ...)` to `text` (whose content is `old`), last edit first so offsets stay valid."""
    offsets = list(accumulate(map(_CHAR_UNITS, old), initial=0))
    with doc.transaction():
        for start, end, insert in reversed(edits):
            if end > start:
                del text[offsets[start]:offsets[end]]
            if insert:
                text.insert(offsets[start], insert)


@dataclass(frozen=True)
class RoomKey:
    org: str
    pid: str
    branch: str
    doc_id: str

    @property
    def name(self) -> str:
        return f"{self.org}|{self.pid}|{self.branch}|{self.doc_id}"


@dataclass(frozen=True)
class Committed:
    raw: str
    version: int
    path: str

    @property
    def seed_key(self) -> str:
        # Hash of the whole raw text, not only the body: a front-matter-only change must never reuse a seed.
        return f"{self.version}:{hashlib.sha256(self.raw.encode('utf-8')).hexdigest()[:12]}"


def seed_update(room_name: str, seed_key: str, raw: str) -> bytes:
    """The same room and seed always give byte-identical items (fixed client id, one insert)."""
    client_id = int(hashlib.sha256(f"{room_name}|{seed_key}".encode("utf-8")).hexdigest()[:7], 16) or 1
    seed = Doc(client_id=client_id)
    seed["content"] = Text(raw)
    return seed.get_update()


def _doc_from(update: bytes) -> Doc:
    doc = Doc()
    doc.apply_update(update)
    return doc


class LiveDoc:
    """A room plus `base`: the CRDT history the server believes is committed, used to merge new commits in."""

    def __init__(self, key: RoomKey, committed: Committed) -> None:
        self.key, self.path, self.seed_key = key, committed.path, committed.seed_key
        update = seed_update(key.name, self.seed_key, committed.raw)
        self.room = YRoom(ydoc=_doc_from(update), ready=True, log=log, exception_handler=exception_logger)
        self.base = _doc_from(update)
        self.snapshots: dict[str, bytes] = {}  # proposal id -> room state when it was saved
        self.joining = 0  # admitted sockets not yet registered as room clients
        self.lock = anyio.Lock()  # one refresh or save at a time

    def text(self) -> str:
        return str(self.room.ydoc.get("content", type=Text))

    async def merge_committed(self, committed: Committed, decided: dict[str, str]) -> None:
        """Approved snapshots join `base` first (their text is already in the room), then whatever else the
        commit changed is applied to `base` as a diff and sent to the room, merged with live edits."""
        for proposal_id, state in decided.items():
            snapshot = self.snapshots.pop(proposal_id)
            if state == "approved":
                self.base.apply_update(snapshot)
        self.path = committed.path
        base_text = self.base.get("content", type=Text)
        current = str(base_text)
        if committed.raw == current:
            return
        edits = await anyio.to_thread.run_sync(text_edits, current, committed.raw)
        apply_edits(self.base, base_text, current, edits)
        self.room.ydoc.apply_update(self.base.get_update(self.room.ydoc.get_state()))


class Refused(Exception):
    def __init__(self, code: int, reason: str) -> None:
        super().__init__(reason)
        self.code, self.reason = code, reason


def _b64(data: bytes) -> bytes:
    return base64.urlsafe_b64encode(data).rstrip(b"=")


def _unb64(data: bytes) -> bytes:
    return base64.urlsafe_b64decode(data + b"=" * (-len(data) % 4))


def _committed(conn: Conn, branch: str, doc_id: str) -> Committed | None:
    row = db.one(conn, "SELECT fm, body, version, path FROM t_docs WHERE branch = ? AND doc_id = ? AND tombstoned = 0",
                 (branch, doc_id))
    return Committed(doc_text(json.loads(row["fm"]), row["body"]), row["version"], row["path"]) if row else None


def _token_by_id(conn: Conn, token_id: str) -> auth.TokenRow:
    try:
        return auth.authenticate_by_id(conn, token_id)
    except ProdoxError as exc:
        raise Refused(CLOSE_BAD_TICKET, "token revoked or expired") from exc


def _is_editor(ctx: Ctx) -> bool:
    return ctx.actor_type == "human" and auth.can(ctx, "propose")


def _editable(conn: Conn, ctx: Ctx, doc_id: str, branch: str | None) -> tuple[str, Committed]:
    if not _is_editor(ctx):
        raise ProdoxError("FORBIDDEN", "only people who may propose changes can edit live")
    branch = ingest.check_branch(branch or auth.get_project(conn, ctx)["default_branch"])
    committed = _committed(conn, branch, doc_id)
    if committed is None:
        raise ProdoxError("NOT_FOUND", f"doc {doc_id} not found")
    return branch, committed


class _Channel:
    """Starlette WebSocket as a pycrdt Channel. The first send means the room registered this client."""

    def __init__(self, websocket: WebSocket, live: LiveDoc) -> None:
        self._ws, self._live, self._released = websocket, live, False

    @property
    def path(self) -> str:
        return self._live.key.name

    def release(self) -> None:
        if not self._released:
            self._released = True
            self._live.joining -= 1

    def __aiter__(self) -> _Channel:
        return self

    async def __anext__(self) -> bytes:
        return await self.recv()

    async def send(self, message: bytes) -> None:
        self.release()
        if self._ws.client_state == WebSocketState.CONNECTED and self._ws.application_state == WebSocketState.CONNECTED:
            await self._ws.send_bytes(message)

    async def recv(self) -> bytes:
        try:
            return await self._ws.receive_bytes()
        except WebSocketDisconnect:
            raise StopAsyncIteration from None


class CollabHub(WebsocketServer):
    """Rooms are opened only by `admit`, which seeds them; `get_room` never creates an unseeded room."""

    def __init__(self, settings: Settings) -> None:
        super().__init__(rooms_ready=True, auto_clean_rooms=True, exception_handler=exception_logger, log=log)
        self.settings = settings
        self.secret = secrets.token_bytes(32)
        self.live: dict[str, LiveDoc] = {}
        self._rooms_lock = anyio.Lock()
        self._server_task: asyncio.Task | None = None
        self._poller: asyncio.Task | None = None

    # ---- tickets ------------------------------------------------------------

    def issue_ticket(self, token_id: str, pid: str, branch: str, doc_id: str) -> str:
        claims = {"tok": token_id, "pid": pid, "branch": branch, "doc": doc_id, "exp": self.settings.clock() + TICKET_TTL_SECONDS}
        body = _b64(json.dumps(claims, separators=(",", ":")).encode("utf-8"))
        return (body + b"." + _b64(hmac.new(self.secret, body, hashlib.sha256).digest())).decode("ascii")

    def verify_ticket(self, ticket: str, pid: str, branch: str, doc_id: str) -> str:
        """Token id the ticket was issued to, or Refused(4401)."""
        body, _, sig = ticket.encode("utf-8").partition(b".")
        if not hmac.compare_digest(sig, _b64(hmac.new(self.secret, body, hashlib.sha256).digest())):
            raise Refused(CLOSE_BAD_TICKET, "invalid ticket")
        claims = json.loads(_unb64(body))
        if claims["exp"] < self.settings.clock():
            raise Refused(CLOSE_BAD_TICKET, "ticket expired")
        if (claims["pid"], claims["branch"], claims["doc"]) != (pid, branch, doc_id):
            raise Refused(CLOSE_BAD_TICKET, "ticket is for another document")
        return claims["tok"]

    # ---- rooms --------------------------------------------------------------

    async def ensure_running(self) -> None:
        if self._server_task is None:
            self._server_task = asyncio.create_task(self.start())
            self._poller = asyncio.create_task(self._poll_forever())
        await self.started.wait()

    async def shutdown(self) -> None:
        if self._poller is not None:
            self._poller.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._poller
        if self._server_task is not None and self.running:
            await self.stop()
        self._server_task = self._poller = None
        self.live.clear()
        self.rooms.clear()

    def _load_for_socket(self, token_id: str, pid: str, branch: str, doc_id: str) -> tuple[RoomKey, Committed]:
        conn = db.connect(self.settings)
        try:
            tok = _token_by_id(conn, token_id)
            try:
                ctx = auth.resolve_ctx(conn, tok, pid)
            except ProdoxError as exc:
                raise Refused(CLOSE_FORBIDDEN, exc.message) from exc
            if not _is_editor(ctx):
                raise Refused(CLOSE_FORBIDDEN, "only people who may propose changes can edit live")
            db.set_tenant(conn, ctx.org_id, ctx.project_id)
            committed = _committed(conn, branch, doc_id)
            if committed is None:
                raise Refused(CLOSE_NOT_FOUND, f"doc {doc_id} not found")
            return RoomKey(ctx.org_id, pid, branch, doc_id), committed
        finally:
            conn.close()

    async def admit(self, pid: str, doc_id: str, branch: str, ticket: str, seed: str) -> LiveDoc:
        """Checks the ticket and role, then opens or joins the room. `seed` must match the room's lineage:
        the live room's seed, or the committed doc's when no room is open (see `ticket` route)."""
        token_id = self.verify_ticket(ticket, pid, branch, doc_id)
        key, committed = await anyio.to_thread.run_sync(self._load_for_socket, token_id, pid, branch, doc_id)
        await self.ensure_running()
        async with self._rooms_lock:
            live = self.live.get(key.name)
            if live is None:
                if seed != committed.seed_key:
                    raise Refused(CLOSE_STALE, "the document changed; reopen the editor")
                live = LiveDoc(key, committed)
                self.live[key.name] = live
                self.rooms[key.name] = live.room
            elif seed != live.seed_key:
                raise Refused(CLOSE_STALE, "the document changed; reopen the editor")
            live.joining += 1
        try:
            await self.start_room(live.room)
        except BaseException:
            live.joining -= 1
            raise
        return live

    async def get_room(self, name: str) -> YRoom:
        if name not in self.rooms:
            raise RuntimeError(f"room {name} was not opened through admit")
        room = self.rooms[name]
        await self.start_room(room)
        return room

    async def delete_room(self, *, name: str | None = None, room: YRoom | None = None) -> None:
        """No-op while anyone is connected or being admitted, so a joining client never lands in a dead room."""
        if name is None:
            assert room is not None
            name = self.get_room_name(room)
        live = self.live.get(name)
        if name not in self.rooms or (live is not None and (live.joining or live.room.clients)):
            return
        self.live.pop(name, None)
        await super().delete_room(name=name)

    # ---- merging commits ----------------------------------------------------

    def _read_state(self, key: RoomKey, proposal_ids: tuple[str, ...]) -> tuple[Committed | None, dict[str, str]]:
        conn = db.connect(self.settings)
        try:
            db.set_tenant(conn, key.org, key.pid)
            # One read snapshot: an approval updates the doc row and the proposal state in one transaction,
            # and seeing only one of them would duplicate or drop the room's text.
            conn.execute("BEGIN")
            try:
                committed = _committed(conn, key.branch, key.doc_id)
                decided: dict[str, str] = {}
                if proposal_ids:
                    marks = ",".join("?" * len(proposal_ids))
                    found = {r["id"]: r["state"] for r in db.rows(conn, f"SELECT id, state FROM t_proposals WHERE id IN ({marks})",
                                                                  proposal_ids)}
                    decided = {p: found.get(p, "missing") for p in proposal_ids if found.get(p) != "pending"}
            finally:
                conn.execute("ROLLBACK")
            return committed, decided
        finally:
            conn.close()

    async def refresh(self, live: LiveDoc) -> None:
        """Caller holds `live.lock`."""
        committed, decided = await anyio.to_thread.run_sync(self._read_state, live.key, tuple(live.snapshots))
        if committed is not None:
            await live.merge_committed(committed, decided)

    async def _poll_forever(self) -> None:
        while True:
            await anyio.sleep(POLL_SECONDS)
            for live in [lv for lv in self.live.values() if lv.room.clients]:
                try:
                    async with live.lock:
                        await self.refresh(live)
                except Exception:  # one broken room must not stop merging for the others
                    log.exception("collab refresh failed for %s", live.key.name)

    async def save(self, live: LiveDoc, conn: Conn, ctx: Ctx, rationale: str, update: bytes | None = None) -> dict[str, Any]:
        async with live.lock:
            if update:
                # The browser sends its full state so text typed just before Save (not yet relayed over the socket) is not lost.
                try:
                    live.room.ydoc.apply_update(update)
                except Exception as exc:  # pycrdt raises a bare RuntimeError/ValueError on malformed updates
                    raise ProdoxError("INVALID_INPUT", "the editor state could not be read") from exc
            await self.refresh(live)
            text = live.text()
            try:
                parse_doc(text, live.path, auth.get_project(conn, ctx).get("doc_scope") == "all")
            except FrontMatterError as exc:
                raise ProdoxError("INVALID_INPUT", f"the editor text is not a valid document: {exc}") from exc
            if len(live.snapshots) >= MAX_PENDING_SNAPSHOTS:
                raise ProdoxError("CONFLICT", "too many proposals from this editing session are waiting for review")
            snapshot = live.room.ydoc.get_update()
            result = await anyio.to_thread.run_sync(partial(
                agents.propose, conn, ctx, path=live.path, content=text, rationale=rationale,
                doc_id=live.key.doc_id, branch=live.key.branch,
            ))
            live.snapshots[result["id"]] = snapshot
            return result


# ---- routes -------------------------------------------------------------------

class TicketBody(BaseModel):
    branch: Branch | None = None


class SaveBody(BaseModel):
    branch: Branch | None = None
    rationale: str = Field(default="", max_length=2000)
    update: str | None = Field(default=None, max_length=4_000_000)  # base64 Yjs state of the sender's editor


router = APIRouter(prefix="/api")


def _hub(request: Request | WebSocket) -> CollabHub:
    return request.app.state.collab


@router.post("/projects/{pid}/collab/{doc_id}/ticket")
async def ticket(doc_id: str, body: TicketBody, request: Request, ctx: Ctx = Depends(project_ctx),
                 conn: Conn = Depends(get_conn)) -> dict[str, str]:
    hub = _hub(request)
    branch, committed = await anyio.to_thread.run_sync(_editable, conn, ctx, doc_id, body.branch)
    pid = ctx.project_id or ""
    live = hub.live.get(RoomKey(ctx.org_id, pid, branch, doc_id).name)
    return {"ticket": hub.issue_ticket(ctx.token_id, pid, branch, doc_id),
            "seed": live.seed_key if live else committed.seed_key,
            "ws_url_path": f"/api/collab/{pid}/{quote(doc_id, safe='')}"}


@router.post("/projects/{pid}/collab/{doc_id}/save")
async def save(doc_id: str, body: SaveBody, request: Request, ctx: Ctx = Depends(project_ctx),
               conn: Conn = Depends(get_conn)) -> dict[str, Any]:
    hub = _hub(request)
    branch, _ = await anyio.to_thread.run_sync(_editable, conn, ctx, doc_id, body.branch)
    live = hub.live.get(RoomKey(ctx.org_id, ctx.project_id or "", branch, doc_id).name)
    if live is None:
        raise ProdoxError("CONFLICT", "no one is editing this document live; open the editor first")
    try:
        update = base64.b64decode(body.update, validate=True) if body.update else None
    except ValueError as exc:  # binascii.Error is a ValueError
        raise ProdoxError("INVALID_INPUT", "update must be standard base64") from exc
    return await hub.save(live, conn, ctx, body.rationale or "Edited live in the reader", update)


@router.websocket("/collab/{pid}/{doc_id}")
async def collab_socket(websocket: WebSocket, pid: str, doc_id: str) -> None:
    hub = _hub(websocket)
    await websocket.accept()
    q = websocket.query_params
    try:
        live = await hub.admit(pid, doc_id, q.get("branch", ""), q.get("ticket", ""), q.get("seed", ""))
    except Refused as exc:
        await websocket.close(code=exc.code, reason=exc.reason)
        return
    except Exception:
        log.exception("collab admit failed for %s/%s", pid, doc_id)
        await websocket.close(code=1011, reason="server error")
        return
    channel = _Channel(websocket, live)
    try:
        await hub.serve(channel)
    finally:
        channel.release()
        await hub.delete_room(name=live.key.name)


def install(app: FastAPI, settings: Settings) -> CollabHub:
    """Adds the co-editing routes and stops the rooms when the app shuts down."""
    hub = CollabHub(settings)
    app.state.collab = hub
    app.include_router(router)
    inner = app.router.lifespan_context

    @asynccontextmanager
    async def lifespan(a: FastAPI):
        async with inner(a) as state:
            try:
                yield state
            finally:
                await hub.shutdown()

    app.router.lifespan_context = lifespan
    return hub
