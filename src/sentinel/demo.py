"""Single-instance public demo sessions and bounded inference accounting."""

import copy
import os
import secrets
import sqlite3
import time
from contextlib import closing
from pathlib import Path

from fastapi import HTTPException

from sentinel.chat import Chat
from sentinel.map_import import ImportedMaps
from sentinel.state import StateStore

COOKIE = "__Host-sentinel"
SESSION_SECONDS = 12 * 60 * 60
SESSION_LIMIT = 128
CALL_LIMIT = 120


class DemoSessions:
    def __init__(self, root, application):
        self.root = Path(root)
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.application = application
        self.chats = {}
        self.slots = Chat().slots
        with closing(self.connect()) as db, db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS sessions (
                    id TEXT PRIMARY KEY, expires INTEGER NOT NULL, writes INTEGER DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS calls (session TEXT NOT NULL, at INTEGER NOT NULL);
            """)

    def connect(self):
        return sqlite3.connect(self.root / "registry.sqlite3", timeout=3)

    def resolve(self, cookie, can_create):
        now = int(time.time())
        with closing(self.connect()) as db, db:
            if (
                cookie
                and db.execute(
                    "SELECT 1 FROM sessions WHERE id=? AND expires>?", (cookie, now)
                ).fetchone()
            ):
                return cookie, False
            if not can_create:
                raise HTTPException(403, "Open or refresh the demo before submitting changes.")
            db.execute("BEGIN IMMEDIATE")
            # Allow in-flight work to finish before removing expired stores.
            for (identity,) in db.execute(
                "SELECT id FROM sessions WHERE expires<?", (now - 600,)
            ).fetchall():
                for suffix in ("sqlite3", "maps.sqlite3"):
                    (self.root / f"{identity}.{suffix}").unlink(missing_ok=True)
                db.execute("DELETE FROM sessions WHERE id=?", (identity,))
            if db.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] >= SESSION_LIMIT:
                raise HTTPException(503, "The demo is at capacity. Please try again later.")
            identity = secrets.token_hex(32)
            db.execute(
                "INSERT INTO sessions(id, expires) VALUES (?,?)", (identity, now + SESSION_SECONDS)
            )
        return identity, True

    def workspace(self, identity):
        path = self.root / f"{identity}.sqlite3"
        service = copy.copy(self.application)
        service.store = StateStore(path)
        return service, ImportedMaps(path)

    def allow_write(self, identity):
        with closing(self.connect()) as db, db:
            result = db.execute(
                "UPDATE sessions SET writes=writes+1 WHERE id=? AND writes<120", (identity,)
            )
            if not result.rowcount:
                raise HTTPException(429, "This demo session reached its operation limit.")

    def chat(self, identity):
        if identity not in self.chats:
            if len(self.chats) >= SESSION_LIMIT:
                self.chats.pop(next(iter(self.chats)))
            self.chats[identity] = Chat(
                slots=self.slots, before_call=lambda: self.reserve_call(identity)
            )
        return self.chats[identity]

    def reserve_call(self, identity):
        now = int(time.time())
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("DELETE FROM calls WHERE at<=?", (now - 86400,))
            for where, args, limit, retry in (
                ("at>?", (now - 60,), 12, "60"),
                ("session=? AND at>?", (identity, now - 60), 4, "60"),
                ("session=?", (identity,), 24, "3600"),
                ("1", (), CALL_LIMIT, "3600"),
            ):
                if (
                    db.execute(f"SELECT COUNT(*) FROM calls WHERE {where}", args).fetchone()[0]
                    >= limit
                ):
                    raise HTTPException(
                        429,
                        "The demo inference limit was reached. Wait before retrying.",
                        headers={"Retry-After": retry},
                    )
            db.execute("INSERT INTO calls VALUES (?,?)", (identity, now))


def configured_origin():
    from urllib.parse import urlsplit

    origin = os.getenv("SENTINEL_PUBLIC_ORIGIN") or os.getenv("RENDER_EXTERNAL_URL")
    if not origin:
        raise ValueError("Set SENTINEL_PUBLIC_ORIGIN to the public HTTPS origin.")
    parsed = urlsplit(origin)
    if (
        parsed.scheme != "https"
        or not parsed.hostname
        or parsed.username is not None
        or parsed.path
        or parsed.query
        or parsed.fragment
        or origin != f"https://{parsed.netloc}"
    ):
        raise ValueError("SENTINEL_PUBLIC_ORIGIN must be a bare HTTPS origin.")
    return origin, parsed.hostname
