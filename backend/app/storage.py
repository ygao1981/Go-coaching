"""One-family SQLite storage. Each write uses a short explicit transaction."""
from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


class Store:
    def __init__(self, path: str):
        self.path = path
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as con:
            con.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS games (
                    id TEXT PRIMARY KEY, data TEXT NOT NULL,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS practice (
                    id TEXT PRIMARY KEY, game_id TEXT NOT NULL, turn INTEGER NOT NULL,
                    note TEXT NOT NULL, created_at TEXT NOT NULL,
                    UNIQUE(game_id, turn),
                    FOREIGN KEY(game_id) REFERENCES games(id) ON DELETE CASCADE
                );
                CREATE TABLE IF NOT EXISTS attempts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, puzzle_id TEXT NOT NULL,
                    correct INTEGER NOT NULL, x INTEGER NOT NULL, y INTEGER NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_attempts_puzzle ON attempts(puzzle_id);
                CREATE TABLE IF NOT EXISTS jobs (
                    id TEXT PRIMARY KEY, game_id TEXT NOT NULL, status TEXT NOT NULL,
                    data TEXT NOT NULL, created_at TEXT NOT NULL,
                    FOREIGN KEY(game_id) REFERENCES games(id) ON DELETE CASCADE
                );
                CREATE TABLE IF NOT EXISTS training_sessions (
                    id TEXT PRIMARY KEY, data TEXT NOT NULL,
                    revision INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                );
            """)

    @contextmanager
    def connect(self, write: bool = False) -> Iterator[sqlite3.Connection]:
        con = sqlite3.connect(self.path, timeout=10)
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA foreign_keys=ON")
        con.execute("PRAGMA busy_timeout=10000")
        try:
            if write:
                con.execute("BEGIN IMMEDIATE")
            yield con
            con.commit()
        except BaseException:
            con.rollback()
            raise
        finally:
            con.close()

    def profile(self, con: sqlite3.Connection | None = None) -> dict:
        if con is None:
            with self.connect() as own:
                row = own.execute("SELECT value FROM settings WHERE key='profile'").fetchone()
        else:
            row = con.execute("SELECT value FROM settings WHERE key='profile'").fetchone()
        default = {"nickname": "小棋手", "rank": "3k", "daily_minutes": 15,
                   "goal": "稳住节奏，学会自己想棋", "guardian_consent": False}
        if row:
            default.update(json.loads(row["value"]))
        return default

    def save_profile(self, data: dict) -> dict:
        with self.connect(True) as con:
            con.execute("INSERT INTO settings(key,value) VALUES('profile',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (json.dumps(data, ensure_ascii=False),))
        return data

    @staticmethod
    def get_game(con: sqlite3.Connection, game_id: str) -> dict | None:
        row = con.execute("SELECT data FROM games WHERE id=?", (game_id,)).fetchone()
        return json.loads(row["data"]) if row else None

    @staticmethod
    def put_game(con: sqlite3.Connection, game: dict) -> None:
        con.execute("INSERT INTO games(id,data,created_at,updated_at) VALUES(?,?,?,?) "
                    "ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at",
                    (game["id"], json.dumps(game, ensure_ascii=False), game["created_at"], game["updated_at"]))

    def games(self) -> list[dict]:
        with self.connect() as con:
            rows = con.execute("SELECT data FROM games ORDER BY updated_at DESC").fetchall()
        return [json.loads(r["data"]) for r in rows]
