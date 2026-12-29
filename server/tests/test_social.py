from uuid import uuid4

import pytest

from tests.conftest import auth


@pytest.fixture
def circle(make_client, token_factory, monkeypatch):
    now = [1_800_000_000_000]
    monkeypatch.setattr("app.db.growth_time_ms", lambda: now[0])
    client = make_client()
    headers = [auth(token_factory(sub=str(i))) for i in range(3)]
    devices = [str(uuid4()) for _ in headers]

    def post(i, path, body):
        response = client.post(path, headers=headers[i], json=body)
        assert response.status_code == 200, response.text
        return response.json()

    def call(i, action=None, **kwargs):
        if not action:
            return client.get("/friends", headers=headers[i]).json()
        return post(i, "/friends", dict(action=action, **kwargs))

    def sync(i, **kwargs):
        post(i, "/me/growth/heartbeat", dict(sessionId=devices[i]))
        return post(i, "/friends/sync", dict(device=devices[i], species="orca", palette="default", **kwargs))

    pair = call(0, "invite", code=call(1)["code"])["contacts"][0]["id"]
    assert not sync(0)["sharing"]
    for i in range(3):
        call(i, "sharing", enabled=True)
        sync(i)
    assert "pet" not in call(1)["contacts"][0]
    assert call(0, "feed", id=pair)["error"]
    call(1, "accept", id=pair)
    return call, sync, pair, now


def test_隐私投喂与过期(circle):
    call, sync, pair, now = circle
    sync(1, sleeping=True)
    assert call(0)["contacts"][0]["pet"] == dict(species="orca", palette="default", sleeping=True, level=1)
    assert call(2, "feed", id=pair)["error"]
    call(1, "quiet", enabled=True)
    assert call(0, "feed", id=pair)["error"] == "offline"
    call(1, "quiet", enabled=False)
    assert not call(0, "feed", id=pair)["error"]
    assert call(0, "feed", id=pair)["error"] == "limit"
    assert sync(1)["snack"]["id"]
    assert sync(1)["snack"] is None
    now[0] += 31_000
    assert call(0)["contacts"][0]["pet"] is None
    sync(1)
    assert not call(0, "feed", id=pair)["error"]
    now[0] += 31_000
    assert sync(1)["snack"] is None
    call(1, "sharing", enabled=False)
    assert not sync(1)["sharing"]
    assert call(0)["contacts"][0]["pet"] is None


def test_邀请与退出(circle):
    call, sync, pair, now = circle
    call(1, "visits", enabled=False)
    assert call(0, "visit", id=pair)["error"]
    call(1, "visits", enabled=True)
    for actor in (0, 1):
        key = call(0, "visit", id=pair)["visit"]["id"]
        assert call(1, "visit", id=pair)["error"] == "busy"
        assert call(0, "welcome", id=key)["error"]
        assert call(2, "welcome", id=key)["error"]
        assert call(1, "welcome", id=key)["visit"]["active"]
        assert sync(0)["visit"]["away"]
        assert not sync(1)["visit"]["away"]
        assert call(2, "end", id=key)["error"]
        assert not call(actor, "end", id=key)["error"]
        assert sync(0)["visit"] is None
    key = call(0, "visit", id=pair)["visit"]["id"]
    call(1, "welcome", id=key)
    now[0] += 21_000
    assert not sync(1)["visit"]
    assert not sync(0)["visit"]
    call(0, "visit", id=pair)
    call(1, "remove", id=pair)
    assert not sync(0)["visit"]
    assert call(0, "feed", id=pair)["error"]


def test_投喂每日限额(circle):
    call, sync, pair, now = circle
    for _ in range(20):
        sync(1)
        assert not call(0, "feed", id=pair)["error"]
        now[0] += 30_000
    sync(1)
    assert call(0, "feed", id=pair)["error"] == "limit"


def test_拒绝邀请与正常到期(circle):
    call, sync, pair, now = circle
    key = call(0, "visit", id=pair)["visit"]["id"]
    assert not call(1, "end", id=key)["visit"]
    assert call(1, "welcome", id=key)["error"]
    key = call(0, "visit", id=pair)["visit"]["id"]
    call(1, "welcome", id=key)
    for _ in range(19):
        now[0] += 15_000
        assert sync(0)["visit"]["active"]
        assert sync(1)["visit"]["active"]
    now[0] += 15_000
    assert sync(0)["visit"] is None
    assert sync(1)["visit"] is None
