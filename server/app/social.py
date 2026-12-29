"""好友在线状态、一次性投喂和限时串门。所有写操作在同一 SQLite 写事务中检查权限。"""
from typing import Literal
from uuid import UUID, uuid4

from pydantic import BaseModel, Field

SCHEMA = """
CREATE TABLE IF NOT EXISTS social (
    sub TEXT PRIMARY KEY, sharing INTEGER DEFAULT 0, feeding INTEGER DEFAULT 1,
    visits INTEGER DEFAULT 1, quiet INTEGER DEFAULT 0,
    device TEXT, seen INTEGER DEFAULT 0, species TEXT, palette TEXT, sleeping INTEGER
);
CREATE TABLE IF NOT EXISTS snacks (
    id TEXT PRIMARY KEY, sender TEXT, recipient TEXT, created INTEGER, consumed INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS snack_recipient ON snacks(recipient, consumed);
CREATE TABLE IF NOT EXISTS visits (
    id TEXT PRIMARY KEY, sender TEXT, recipient TEXT, accepted INTEGER, until_ms INTEGER
);
"""
SECOND = 1000
DAY = 86400 * SECOND


class Preference(BaseModel):
    action: Literal["sharing", "feeding", "visits", "quiet"]
    enabled: bool


class Interaction(BaseModel):
    action: Literal["feed", "visit", "welcome", "end"]
    id: UUID


class Presence(BaseModel):
    device: UUID
    species: str | None = Field(None, pattern=r"^[a-z0-9_-]{1,48}$")
    palette: str | None = Field(None, pattern=r"^[a-z0-9_-]{1,48}$")
    sleeping: bool = False


def settings(conn, sub):
    row = conn.execute("SELECT * FROM social WHERE sub=?", (sub,)).fetchone()
    return {key: bool(row[key]) if row else key != "sharing"
            for key in ("sharing", "feeding", "visits", "quiet")}


def pet(conn, sub, now):
    row = conn.execute(
        """SELECT s.*, g.total_ms FROM social s JOIN pet_growth g ON g.player_sub=s.sub
           WHERE s.sub=? AND s.sharing AND s.seen>? AND g.last_seen_ms>? AND s.species IS NOT NULL""",
        (sub, now - 20_000, now - 80_000),
    ).fetchone()
    if not row:
        return None
    return dict(species=row["species"], palette=row["palette"], sleeping=bool(row["sleeping"]),
                level=1 + row["total_ms"] // 1_800_000)


def visit(conn, sub, now):
    row = conn.execute("SELECT * FROM visits WHERE ? IN (sender, recipient)", (sub,)).fetchone()
    if not row:
        return None
    away = row["sender"] == sub
    other = row["recipient"] if away else row["sender"]
    appearance = pet(conn, other, now)
    if row["until_ms"] <= now or not appearance or not pet(conn, sub, now):
        return None
    name = conn.execute("SELECT username FROM friend_profiles WHERE sub=?", (other,)).fetchone()
    return dict(id=row["id"], username=name[0], away=away, active=bool(row["accepted"]),
                remaining=row["until_ms"] - now, pet=appearance)


def disconnect(conn, sub, other):
    for table in ("visits", "snacks"):
        condition = "? IN (sender, recipient) AND ? IN (sender, recipient)"
        sql = "DELETE FROM visits" if table == "visits" else "UPDATE snacks SET consumed=1"
        conn.execute(f"{sql} WHERE {condition}", (sub, other))


def interact(conn, sub, cmd, now):
    action = cmd.action
    if isinstance(cmd, Preference):
        conn.execute("INSERT OR IGNORE INTO social(sub) VALUES (?)", (sub,))
        # 列名限定为 Preference.action 的四种取值
        conn.execute(f"UPDATE social SET {action}=? WHERE sub=?", (cmd.enabled, sub))
        prefs = settings(conn, sub)
        if not prefs["sharing"]:
            conn.execute("UPDATE social SET seen=0,device=NULL,species=NULL,palette=NULL,sleeping=NULL WHERE sub=?", (sub,))
        if prefs["quiet"] or not prefs["sharing"] or not prefs["visits"]:
            conn.execute("DELETE FROM visits WHERE ? IN (sender, recipient)", (sub,))
        if prefs["quiet"] or not prefs["sharing"] or not prefs["feeding"]:
            conn.execute("UPDATE snacks SET consumed=1 WHERE recipient=?", (sub,))
        return

    if action in ("welcome", "end"):
        if action == "end":
            result = conn.execute("DELETE FROM visits WHERE id=? AND ? IN (sender, recipient)", (str(cmd.id), sub))
        else:
            if not visit(conn, sub, now):
                return "unavailable"
            result = conn.execute(
                "UPDATE visits SET accepted=1, until_ms=? WHERE id=? AND recipient=? AND accepted=0",
                (now + 300_000, str(cmd.id), sub),
            )
        return None if result.rowcount else "unavailable"

    pair = conn.execute(
        "SELECT sender,recipient FROM friendships WHERE id=? AND accepted AND ? IN (sender,recipient)",
        (str(cmd.id), sub),
    ).fetchone()
    if not pair:
        return "unavailable"
    other = pair[1] if pair[0] == sub else pair[0]
    prefs = settings(conn, other)
    if not pet(conn, other, now) or prefs["quiet"]:
        return "offline"
    if action == "feed":
        if not prefs["feeding"] or (v := visit(conn, other, now)) and v["away"] and v["active"]:
            return "offline"
        conn.execute("DELETE FROM snacks WHERE created<=?", (now - DAY,))
        count, last = conn.execute(
            "SELECT count(*), max(CASE WHEN recipient=? THEN created END) FROM snacks WHERE sender=?",
            (other, sub),
        ).fetchone()
        if count >= 20 or (last is not None and now - last < 30_000):
            return "limit"
        conn.execute("INSERT INTO snacks VALUES (?,?,?,?,0)", (str(uuid4()), sub, other, now))
        return

    if not prefs["visits"] or not pet(conn, sub, now) or settings(conn, sub)["quiet"]:
        return "offline"
    for player in (sub, other):
        if visit(conn, player, now):
            return "busy"
        conn.execute("DELETE FROM visits WHERE ? IN (sender, recipient)", (player,))
    conn.execute("INSERT INTO visits VALUES (?,?,?,0,?)", (str(uuid4()), sub, other, now + 60_000))


def sync(conn, sub, body, now):
    row = conn.execute("SELECT * FROM social WHERE sub=?", (sub,)).fetchone()
    empty = dict(sharing=False, visit=None, snack=None)
    if not row or not row["sharing"]:
        return empty
    device = str(body.device)
    if row["device"] != device and row["seen"] > now - 20_000:
        return empty
    if row["seen"] <= now - 20_000:
        conn.execute("DELETE FROM visits WHERE ? IN (sender, recipient)", (sub,))
    if not body.species or not body.palette:
        return dict(empty, sharing=True)
    conn.execute("UPDATE social SET device=?, seen=?, species=?, palette=?, sleeping=? WHERE sub=?",
                 (device, now, body.species, body.palette, body.sleeping, sub))
    current = visit(conn, sub, now)
    snack = None
    if not (current and current["away"] and current["active"]):
        event = conn.execute(
            """SELECT s.id, p.username, s.created FROM snacks s JOIN friend_profiles p ON p.sub=s.sender
               WHERE s.recipient=? AND NOT s.consumed AND s.created>? ORDER BY s.created LIMIT 1""",
            (sub, now - 30_000),
        ).fetchone()
        if event:
            conn.execute("UPDATE snacks SET consumed=1 WHERE id=?", (event["id"],))
            snack = dict(id=event["id"], username=event["username"], remaining=event["created"]+30_000-now)
    return dict(sharing=True, visit=current, snack=snack)
