"""鱼友圈单独建档，查看好友不会让玩家进入铲屎排行榜。"""
import secrets
from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app import db, social
from app.auth import Identity, fetch_username


class Invite(BaseModel):
    action: Literal["invite"]
    code: str = Field(pattern=r"^[A-F0-9]{12}$")


class Decision(BaseModel):
    action: Literal["accept", "reject", "remove"]
    id: UUID


def profile_code(conn, identity, settings):
    sub = identity.claims["sub"]
    row = conn.execute("SELECT code FROM friend_profiles WHERE sub = ?", (sub,)).fetchone()
    if row:
        return row["code"]
    # 不将 PocketID 的内部标识作为昵称公开。
    name = fetch_username(identity.token, settings) or identity.claims.get("preferred_username")
    while True:
        code = secrets.token_hex(6).upper()
        conn.execute(
            "INSERT OR IGNORE INTO friend_profiles VALUES (?, ?, ?)",
            (sub, code, name or f"鱼友 {code[-4:]}"),
        )
        row = conn.execute("SELECT code FROM friend_profiles WHERE sub = ?", (sub,)).fetchone()
        if row:
            return row["code"]


def change(conn, sub, command):
    if isinstance(command, Invite):
        target = conn.execute(
            "SELECT sub FROM friend_profiles WHERE code = ?", (command.code,)
        ).fetchone()
        if not target:
            return "unknown"
        if target["sub"] == sub:
            return "self"
        # 双向同时申请也只能创建一条记录，必须由接收方明确接受。
        result = conn.execute(
            "INSERT OR IGNORE INTO friendships(id, sender, recipient) VALUES (?, ?, ?)",
            (str(uuid4()), sub, target["sub"]),
        )
        return None if result.rowcount else "duplicate"

    # 权限和状态在写入时一起检查，过期请求不会影响重新建立的关系。
    if command.action == "remove":
        result = conn.execute(
            "DELETE FROM friendships WHERE id = ? AND accepted = 1 AND ? IN (sender, recipient) RETURNING sender, recipient",
            (str(command.id), sub),
        )
        pair = result.fetchone()
        if not pair:
            return "unavailable"
        social.disconnect(conn, *pair)
        return None
    else:
        statement = "UPDATE friendships SET accepted = 1" if command.action == "accept" else "DELETE FROM friendships"
        result = conn.execute(
            statement + " WHERE id = ? AND accepted = 0 AND recipient = ?",
            (str(command.id), sub),
        )
    return None if result.rowcount else "unavailable"


def router(settings, current_identity):
    routes = APIRouter()

    def snapshot(identity, command=None):
        sub = identity.claims["sub"]
        with db.connect(settings.db_path) as conn:
            code = profile_code(conn, identity, settings)
            if not conn.in_transaction:
                conn.execute("BEGIN IMMEDIATE" if command else "BEGIN")
            now = db.growth_time_ms()
            if isinstance(command, (social.Interaction, social.Preference)):
                error = social.interact(conn, sub, command, now)
            else:
                error = change(conn, sub, command) if command else None
            rows = conn.execute(
                """
                SELECT f.id, p.username, p.sub,
                    CASE WHEN f.accepted THEN 'friend'
                         WHEN f.sender = :sub THEN 'outgoing' ELSE 'incoming' END AS status
                FROM friendships f JOIN friend_profiles p
                    ON p.sub = CASE WHEN f.sender = :sub THEN f.recipient ELSE f.sender END
                WHERE f.sender = :sub OR f.recipient = :sub
                ORDER BY f.rowid DESC
                """, {"sub": sub},
            )
            contacts = []
            for row in rows:
                contact = dict(row)
                other = contact.pop("sub")
                if contact["status"] == "friend":
                    contact["pet"] = social.pet(conn, other, now)
                contacts.append(contact)
            return dict(code=code, contacts=contacts, error=error, preferences=social.settings(conn, sub),
                        visit=social.visit(conn, sub, now))

    @routes.post("/friends/sync")
    def sync(body: social.Presence, identity: Identity = Depends(current_identity)):
        with db.connect(settings.db_path) as conn:
            conn.execute("BEGIN IMMEDIATE")
            return social.sync(conn, identity.claims["sub"], body, db.growth_time_ms())

    @routes.get("/friends")
    def get_friends(identity: Identity = Depends(current_identity)):
        return snapshot(identity)

    @routes.post("/friends")
    def update_friends(command: Invite | Decision | social.Preference | social.Interaction,
                       identity: Identity = Depends(current_identity)):
        return snapshot(identity, command)

    return routes
