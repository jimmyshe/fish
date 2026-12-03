from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest

from app import db
from tests.conftest import auth


@pytest.fixture
def growth_clock(monkeypatch):
    clock = [1_800_000_000_000]
    monkeypatch.setattr(db, "growth_time_ms", lambda: clock[0])

    def advance(seconds):
        clock[0] += seconds * 1_000

    return advance


def test_等级报到需要认证并按玩家隔离(make_client, token_factory, growth_clock):
    client = make_client()
    path = "/me/growth/heartbeat"
    body = {"sessionId": str(uuid4())}
    alice = auth(token_factory(sub="alice"))
    bob = auth(token_factory(sub="bob"))

    assert client.post(path, json=body).status_code == 401
    assert client.post(path, json={"sessionId": "bad"}, headers=alice).status_code == 422
    assert client.post(path, json=body, headers=alice).json() == {
        "level": 1, "experience": 0, "experiencePerLevel": 30,
    }
    growth_clock(60)
    assert client.post(path, json=body, headers=alice).json()["experience"] == 1
    assert client.post(path, json=body, headers=bob).json()["experience"] == 0
    assert client.get("/leaderboard", headers=alice).json()["entries"] == []


def test_合并多设备重叠且只接受90秒内的报到(make_client, token_factory, growth_clock):
    client = make_client()
    headers = auth(token_factory())
    device_a, device_b, device_c = (str(uuid4()) for _ in range(3))

    def experience(session):
        return client.post(
            "/me/growth/heartbeat", json={"sessionId": session}, headers=headers,
        ).json()["experience"]

    assert experience(device_a) == 0
    growth_clock(30)
    assert experience(device_b) == 0
    growth_clock(30)
    assert experience(device_b) == 0
    growth_clock(30)
    assert experience(device_a) == 1  # [0, 90] 覆盖 B 已经累计的 [30, 60]
    assert experience(device_a) == 1  # 同时刻重试
    growth_clock(91)
    assert experience(device_a) == 1  # 断线 91 秒，新的起点
    growth_clock(30)
    assert experience(device_c) == 1  # 新会话首报，休眠等造成的间隔不会被补算
    growth_clock(30)
    assert experience(device_c) == 2  # 90 + 30 秒，旧区间淘汰后累计值仍保留


def test_半小时升级并保留余下的经验(make_client, token_factory, growth_clock):
    client = make_client()
    headers = auth(token_factory())
    body = {"sessionId": str(uuid4())}

    def heartbeat():
        return client.post("/me/growth/heartbeat", json=body, headers=headers).json()

    assert heartbeat()["level"] == 1
    for _ in range(19):
        growth_clock(90)
        heartbeat()
    growth_clock(89)
    assert heartbeat() == {"level": 1, "experience": 29, "experiencePerLevel": 30}
    growth_clock(1)
    assert heartbeat() == {"level": 2, "experience": 0, "experiencePerLevel": 30}
    growth_clock(60)
    assert heartbeat() == {"level": 2, "experience": 1, "experiencePerLevel": 30}


def test_同时报到只累计一次且服务器重启后保留进度(
    make_client, token_factory, growth_clock, tmp_path,
):
    database = tmp_path / "growth.db"
    client = make_client(database=database)
    headers = auth(token_factory())
    device_a, device_b = (str(uuid4()) for _ in range(2))

    def heartbeat(server, session):
        return server.post(
            "/me/growth/heartbeat", json={"sessionId": session}, headers=headers,
        ).json()["experience"]

    assert heartbeat(client, device_a) == 0
    assert heartbeat(client, device_b) == 0
    growth_clock(60)
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(heartbeat, client, device_a)
        second = pool.submit(heartbeat, client, device_b)
        assert first.result() == second.result() == 1

    restarted = make_client(database=database)
    assert heartbeat(restarted, str(uuid4())) == 1
