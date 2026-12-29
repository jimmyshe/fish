from uuid import UUID
import tomllib
from pathlib import Path

from fastapi import Depends, FastAPI, Header, HTTPException, Response
from pydantic import BaseModel

from app import db, friends
from app.auth import AuthError, Identity, JwksClient, decode_token, fetch_username
from app.config import Settings


def _read_version() -> str:
    """版本唯一来源：pyproject.toml 的 project.version（Docker 镜像里同样拷到项目根）"""
    pyproject = Path(__file__).parent.parent / "pyproject.toml"
    with pyproject.open("rb") as f:
        return tomllib.load(f)["project"]["version"]


class EventIn(BaseModel):
    eventId: UUID


class PreferencesIn(BaseModel):
    showOnLeaderboard: bool


class GrowthHeartbeatIn(BaseModel):
    sessionId: UUID


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    db.init_db(settings.db_path)
    jwks_client = JwksClient(settings.jwks_url)
    app = FastAPI(title="fish-server")

    def current_identity(authorization: str | None = Header(default=None)) -> Identity:
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(status_code=401)
        token = authorization.removeprefix("Bearer ")
        try:
            claims = decode_token(token, settings, jwks_client)
        except AuthError:
            raise HTTPException(status_code=401)
        return Identity(claims=claims, token=token)

    def provision(conn, sub: str, token: str) -> None:
        # 仅在建档时调 userinfo 取用户名；PocketID 抖动时回退 sub，不阻塞建档
        if db.get_player(conn, sub) is not None:
            return
        username = fetch_username(token, settings) or sub
        db.ensure_player(conn, sub, username)

    @app.get("/health")
    def health():
        return {"status": "ok", "version": _read_version()}

    @app.post("/me/growth/heartbeat")
    def post_growth_heartbeat(body: GrowthHeartbeatIn, identity: Identity = Depends(current_identity)):
        with db.connect(settings.db_path) as conn:
            total_ms = db.record_growth_heartbeat(conn, identity.claims["sub"], str(body.sessionId))
        completed_levels, experience = divmod(total_ms // 60_000, 30)
        return {"level": completed_levels + 1, "experience": experience, "experiencePerLevel": 30}

    @app.post("/events", status_code=204)
    def post_event(body: EventIn, identity: Identity = Depends(current_identity)):
        sub = identity.claims["sub"]
        with db.connect(settings.db_path) as conn:
            if db.recent_event_count(conn, sub, 60) >= settings.rate_limit_per_minute:
                raise HTTPException(status_code=429)
            provision(conn, sub, identity.token)
            db.record_event(conn, sub, str(body.eventId))
        return Response(status_code=204)

    def leaderboard_view(sub: str) -> dict:
        with db.connect(settings.db_path) as conn:
            rows = db.all_player_counts(conn)
        entries = []
        me = {"rank": None, "count": 0, "showOnLeaderboard": True}
        # 全体玩家参与排名，隐藏和百名以外的玩家仍能看到自己的名次。
        for rank, row in enumerate(rows, start=1):
            show = bool(row["show_on_leaderboard"])
            if row["sub"] == sub:
                me = {"rank": rank, "count": row["count"], "showOnLeaderboard": show}
            if show and len(entries) < 100:
                entries.append({"rank": rank, "username": row["username"], "count": row["count"]})
        return {"entries": entries, "me": me}

    @app.get("/me")
    def get_me(identity: Identity = Depends(current_identity)):
        # 兼容仍单独读取个人数据的旧客户端。
        return leaderboard_view(identity.claims["sub"])["me"]

    @app.get("/leaderboard")
    def get_leaderboard(identity: Identity = Depends(current_identity)):
        return leaderboard_view(identity.claims["sub"])

    @app.put("/me/preferences")
    def put_preferences(body: PreferencesIn, identity: Identity = Depends(current_identity)):
        sub = identity.claims["sub"]
        with db.connect(settings.db_path) as conn:
            provision(conn, sub, identity.token)
            db.set_show_on_leaderboard(conn, sub, body.showOnLeaderboard)
        return {"showOnLeaderboard": body.showOnLeaderboard}

    app.include_router(friends.router(settings, current_identity))
    return app
