"""Local sign-in for the web reader: a "Who are you?" picker for passwordless users, scrypt passwords otherwise."""

from __future__ import annotations

import hashlib
import hmac
import math
import secrets
import threading
from collections import deque
from typing import Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from . import auth, db
from .auth import TokenRow, get_conn, token_row
from .db import Conn
from .errors import ProdoxError

router = APIRouter(prefix="/api/auth")

_N, _R, _P, _SALT_BYTES = 2**14, 8, 1, 16
_SESSION_DAYS = 30
_WRONG = "Wrong email or password"


def normalize_email(email: str) -> str:
    return email.strip().lower()


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(_SALT_BYTES)
    digest = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=_N, r=_R, p=_P)
    return f"scrypt${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, salt_hex, hash_hex = stored.split("$")
        salt, expected = bytes.fromhex(salt_hex), bytes.fromhex(hash_hex)
    except ValueError:
        return False
    if scheme != "scrypt":
        return False
    digest = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=_N, r=_R, p=_P)
    return hmac.compare_digest(digest, expected)


def set_password(conn: Conn, user_id: str, password: str, keep_token: str | None = None) -> None:
    """Store a new hash and sign the person out everywhere else (their other human tokens are revoked)."""
    if len(password) < 8:
        raise ProdoxError("INVALID_INPUT", "Password must be at least 8 characters")
    with db.tx(conn):
        conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (hash_password(password), user_id))
        conn.execute(
            "UPDATE tokens SET revoked = 1 WHERE user_id = ? AND actor_type = 'human' AND id IS NOT ?", (user_id, keep_token)
        )


class LoginGuard:
    """Failed password sign-ins per email and per client address within a sliding window.

    A key locks once it has `LIMIT` failures inside `WINDOW` seconds and unlocks as the oldest of them age out.
    Attempts refused while locked are not counted, so a slow trickle of guesses cannot keep an email locked.
    Picker (passwordless) sign-ins never touch it. In memory and bounded: a restart forgets it (local install)."""

    LIMIT = {"email": 5, "ip": 20}
    WINDOW = 900.0
    MAX_ENTRIES = 10_000

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._fails: dict[tuple[str, str], deque[float]] = {}  # key -> failure times, oldest first

    def _recent(self, key: tuple[str, str], now: float) -> deque[float]:
        times = self._fails.get(key)
        if times is None:
            return deque()
        while times and times[0] <= now - self.WINDOW:
            times.popleft()
        if not times:
            del self._fails[key]
        return times

    def check(self, keys: list[tuple[str, str]], now: float) -> None:
        wait = 0.0
        with self._lock:
            for key in keys:
                times = self._recent(key, now)
                limit = self.LIMIT[key[0]]
                if len(times) >= limit:
                    # Unlocks when enough failures leave the window to drop below the limit.
                    wait = max(wait, times[len(times) - limit] + self.WINDOW - now)
        if wait > 0:
            secs = math.ceil(wait)
            raise ProdoxError("RATE_LIMITED", f"Too many sign-in attempts. Try again in {secs} second{'s' if secs != 1 else ''}.")

    def failed(self, keys: list[tuple[str, str]], now: float) -> None:
        with self._lock:
            if len(self._fails) >= self.MAX_ENTRIES:
                for key in list(self._fails):
                    self._recent(key, now)
                if len(self._fails) >= self.MAX_ENTRIES:
                    self._fails.clear()
            for key in keys:
                times = self._recent(key, now)
                times.append(now)
                while len(times) > self.LIMIT[key[0]]:
                    times.popleft()
                self._fails[key] = times

    def succeeded(self, keys: list[tuple[str, str]]) -> None:
        with self._lock:
            for key in keys:
                self._fails.pop(key, None)


def _guard_keys(request: Request, email: str) -> list[tuple[str, str]]:
    return [("email", email), ("ip", request.client.host if request.client else "anon")]


class LoginBody(BaseModel):
    email: str = Field(min_length=3, max_length=200)
    password: str | None = Field(default=None, max_length=200)


class PasswordBody(BaseModel):
    password: str = Field(min_length=8, max_length=200)
    current_password: str | None = Field(default=None, max_length=200)


@router.get("/accounts")
def accounts(conn: Conn = Depends(get_conn)) -> list[dict[str, Any]]:
    """Only passwordless org members are listed; users with a password must type their email."""
    rows = db.rows(
        conn,
        "SELECT DISTINCT u.email, u.name FROM users u JOIN org_members m ON m.user_id = u.id "
        "WHERE u.password_hash IS NULL ORDER BY u.name, u.email",
    )
    return [{"email": r["email"], "name": r["name"], "has_password": False} for r in rows]


@router.post("/login")
def login(body: LoginBody, request: Request, conn: Conn = Depends(get_conn)) -> dict[str, str]:
    guard: LoginGuard = request.app.state.login_guard
    email = normalize_email(body.email)
    keys, now = _guard_keys(request, email), conn.settings.clock()
    user = db.one(conn, "SELECT id, email, name, password_hash FROM users WHERE lower(email) = ?", (email,))
    member = db.one(conn, "SELECT org_id FROM org_members WHERE user_id = ? ORDER BY rowid LIMIT 1", (user["id"],)) if user else None
    # Picker sign-ins have no secret to guess, so the failure limit only guards password and unknown-email attempts.
    picker = member is not None and user["password_hash"] is None
    if not picker:
        guard.check(keys, now)
        if member is None or not (body.password and verify_password(body.password, user["password_hash"])):
            guard.failed(keys, now)
            raise ProdoxError("UNAUTHENTICATED", _WRONG)
        guard.succeeded(keys)
    raw, _, _ = auth.issue_token(conn, member["org_id"], user["id"], None, "human", "web sign-in", ttl_days=_SESSION_DAYS)
    return {"token": raw, "name": user["name"], "email": user["email"]}


@router.post("/password")
def password(
    body: PasswordBody, request: Request, tok: TokenRow = Depends(token_row), conn: Conn = Depends(get_conn),
) -> dict[str, bool]:
    if tok.actor_type != "human" or not tok.user_id:
        raise ProdoxError("FORBIDDEN", "Only people can set a password")
    user = db.one(conn, "SELECT email, password_hash FROM users WHERE id = ?", (tok.user_id,))
    if user and user["password_hash"] is not None:
        guard: LoginGuard = request.app.state.login_guard
        keys, now = _guard_keys(request, normalize_email(user["email"])), conn.settings.clock()
        guard.check(keys, now)
        if not (body.current_password and verify_password(body.current_password, user["password_hash"])):
            guard.failed(keys, now)
            raise ProdoxError("INVALID_INPUT", "Your current password is not right")
        guard.succeeded(keys)
    set_password(conn, tok.user_id, body.password, keep_token=tok.id)
    return {"ok": True}


@router.post("/logout")
def logout(tok: TokenRow = Depends(token_row), conn: Conn = Depends(get_conn)) -> dict[str, bool]:
    conn.execute("UPDATE tokens SET revoked = 1 WHERE id = ?", (tok.id,))
    return {"ok": True}
