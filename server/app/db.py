import os
import sqlite3
import time
from app import social

SCHEMA = """
CREATE TABLE IF NOT EXISTS friend_profiles (
    sub TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    username TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS friendships (
    id TEXT PRIMARY KEY,
    sender TEXT NOT NULL REFERENCES friend_profiles(sub),
    recipient TEXT NOT NULL REFERENCES friend_profiles(sub),
    accepted INTEGER NOT NULL DEFAULT 0,
    CHECK (sender <> recipient)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_friend_pair
    ON friendships(min(sender, recipient), max(sender, recipient));
CREATE INDEX IF NOT EXISTS idx_friend_sender ON friendships(sender);
CREATE INDEX IF NOT EXISTS idx_friend_recipient ON friendships(recipient);
CREATE TABLE IF NOT EXISTS players (
    sub TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    show_on_leaderboard INTEGER NOT NULL DEFAULT 1,
    created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS scoop_events (
    event_id TEXT NOT NULL,
    player_sub TEXT NOT NULL REFERENCES players(sub),
    created_at REAL NOT NULL,
    PRIMARY KEY (event_id, player_sub)
);
CREATE INDEX IF NOT EXISTS idx_events_player_time ON scoop_events(player_sub, created_at);
CREATE TABLE IF NOT EXISTS pet_growth (
    player_sub TEXT PRIMARY KEY,
    total_ms INTEGER NOT NULL,
    last_seen_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pet_growth_sessions (
    player_sub TEXT NOT NULL,
    session_id TEXT NOT NULL,
    last_seen_ms INTEGER NOT NULL,
    PRIMARY KEY (player_sub, session_id)
);
CREATE INDEX IF NOT EXISTS idx_growth_sessions_time
    ON pet_growth_sessions(player_sub, last_seen_ms);
CREATE TABLE IF NOT EXISTS pet_growth_intervals (
    player_sub TEXT NOT NULL,
    start_ms INTEGER NOT NULL,
    end_ms INTEGER NOT NULL,
    PRIMARY KEY (player_sub, end_ms)
);
"""


def connect(db_path: str) -> sqlite3.Connection:
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    return conn


def init_db(db_path: str) -> None:
    parent = os.path.dirname(db_path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    with connect(db_path) as conn:
        conn.executescript(SCHEMA + social.SCHEMA)


def ensure_player(conn: sqlite3.Connection, sub: str, username: str) -> None:
    conn.execute(
        "INSERT OR IGNORE INTO players(sub, username, show_on_leaderboard, created_at)"
        " VALUES (?, ?, 1, ?)",
        (sub, username, time.time()),
    )


def record_event(conn: sqlite3.Connection, sub: str, event_id: str) -> None:
    conn.execute(
        "INSERT OR IGNORE INTO scoop_events(event_id, player_sub, created_at) VALUES (?, ?, ?)",
        (event_id, sub, time.time()),
    )


def count_events(conn: sqlite3.Connection, sub: str) -> int:
    row = conn.execute(
        "SELECT COUNT(*) AS c FROM scoop_events WHERE player_sub = ?", (sub,)
    ).fetchone()
    return row["c"]


def recent_event_count(conn: sqlite3.Connection, sub: str, window_seconds: float) -> int:
    row = conn.execute(
        "SELECT COUNT(*) AS c FROM scoop_events WHERE player_sub = ? AND created_at > ?",
        (sub, time.time() - window_seconds),
    ).fetchone()
    return row["c"]


def all_player_counts(conn: sqlite3.Connection) -> list[sqlite3.Row]:
    return conn.execute(
        """
        SELECT p.sub, p.username, p.show_on_leaderboard, COUNT(e.event_id) AS count
        FROM players p
        LEFT JOIN scoop_events e ON e.player_sub = p.sub
        GROUP BY p.sub
        ORDER BY count DESC, p.sub ASC
        """
    ).fetchall()


def get_player(conn: sqlite3.Connection, sub: str) -> sqlite3.Row | None:
    return conn.execute("SELECT * FROM players WHERE sub = ?", (sub,)).fetchone()


def set_show_on_leaderboard(conn: sqlite3.Connection, sub: str, show: bool) -> None:
    conn.execute(
        "UPDATE players SET show_on_leaderboard = ? WHERE sub = ?",
        (1 if show else 0, sub),
    )


def record_growth_heartbeat(conn: sqlite3.Connection, sub: str, session_id: str) -> int:
    # 同一事务内读写会话、合并时间区间和累计时长，串行处理并发报到。
    conn.execute("BEGIN IMMEDIATE")
    now_ms = growth_time_ms()
    growth = conn.execute(
        "SELECT total_ms, last_seen_ms FROM pet_growth WHERE player_sub = ?", (sub,),
    ).fetchone()
    total_ms = growth["total_ms"] if growth else 0
    if growth:
        # 服务器时钟短暂回拨时暂停累计，直到重新追上上次报到时刻。
        now_ms = max(now_ms, growth["last_seen_ms"])
    cutoff_ms = now_ms - 90_000
    conn.execute(
        "DELETE FROM pet_growth_sessions WHERE player_sub = ? AND last_seen_ms < ?",
        (sub, cutoff_ms),
    )
    session = conn.execute(
        "SELECT last_seen_ms FROM pet_growth_sessions WHERE player_sub = ? AND session_id = ?",
        (sub, session_id),
    ).fetchone()
    conn.execute(
        "INSERT INTO pet_growth_sessions VALUES (?, ?, ?)"
        " ON CONFLICT(player_sub, session_id) DO UPDATE SET last_seen_ms = excluded.last_seen_ms",
        (sub, session_id, now_ms),
    )

    # 已计入总时长的旧区间不再参与去重，未来有效区间的起点不会早于此边界。
    conn.execute(
        "DELETE FROM pet_growth_intervals WHERE player_sub = ? AND end_ms <= ?",
        (sub, cutoff_ms),
    )
    if session and session["last_seen_ms"] < now_ms:
        start_ms = session["last_seen_ms"]
        overlapping = conn.execute(
            "SELECT start_ms, end_ms FROM pet_growth_intervals"
            " WHERE player_sub = ? AND end_ms >= ? ORDER BY end_ms",
            (sub, start_ms),
        ).fetchall()
        # 新区间的终点是当前时刻，已有区间的终点均不比它晚。
        merged_start_ms = min(start_ms, overlapping[0]["start_ms"]) if overlapping else start_ms
        total_ms += now_ms - merged_start_ms - sum(
            row["end_ms"] - row["start_ms"] for row in overlapping
        )
        conn.execute(
            "DELETE FROM pet_growth_intervals WHERE player_sub = ? AND end_ms >= ?",
            (sub, start_ms),
        )
        conn.execute(
            "INSERT INTO pet_growth_intervals VALUES (?, ?, ?)",
            (sub, merged_start_ms, now_ms),
        )

    conn.execute(
        "INSERT INTO pet_growth VALUES (?, ?, ?)"
        " ON CONFLICT(player_sub) DO UPDATE SET"
        " total_ms = excluded.total_ms, last_seen_ms = excluded.last_seen_ms",
        (sub, total_ms, now_ms),
    )
    return total_ms


def growth_time_ms() -> int:
    return time.time_ns() // 1_000_000
