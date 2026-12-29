from tests.conftest import auth


def test_好友申请权限与持久化(make_client, token_factory, tmp_path):
    path = tmp_path / "friends.db"
    client = make_client(database=path)
    a, b, c = [auth(token_factory(sub=s)) for s in ("first", "second", "other")]
    make_client.stub_userinfo("first", body={"preferred_username": "小鱼"})

    def read(headers):
        return client.get("/friends", headers=headers).json()

    def send(headers, **body):
        return client.post("/friends", headers=headers, json=body).json()

    assert client.get("/friends").status_code == 401
    assert client.post("/friends", json={"action": "invite", "code": "A"*12}).status_code == 401
    assert client.post("/friends", headers=a, json={"action": "invite", "code": ""}).status_code == 422
    mine, theirs = read(a)["code"], read(b)["code"]
    assert mine != theirs
    assert client.get("/leaderboard", headers=a).json()["entries"] == []
    assert send(a, action="invite", code=mine)["error"] == "self"
    assert send(a, action="invite", code="0"*12)["error"] == "unknown"
    assert send(a, action="invite", code=theirs)["contacts"][0]["status"] == "outgoing"
    assert send(a, action="invite", code=theirs)["error"] == "duplicate"
    assert send(b, action="invite", code=mine)["error"] == "duplicate"
    request_id = read(b)["contacts"][0]["id"]
    assert read(b)["contacts"] == [{"id": request_id, "username": "小鱼", "status": "incoming"}]
    for actor in (a, c):
        for action in ("accept", "reject", "remove"):
            assert send(actor, action=action, id=request_id)["error"] == "unavailable"
    assert send(b, action="reject", id=request_id)["contacts"] == []
    assert read(a)["contacts"] == []
    new_id = send(a, action="invite", code=theirs)["contacts"][0]["id"]
    assert send(b, action="accept", id=request_id)["error"] == "unavailable"
    assert send(b, action="accept", id=new_id)["error"] is None
    client = make_client(database=path)
    assert read(a)["code"] == mine
    assert read(a)["contacts"][0]["status"] == read(b)["contacts"][0]["status"] == "friend"
    assert send(c, action="remove", id=new_id)["contacts"] == []
    assert send(b, action="reject", id=new_id)["error"] == "unavailable"
    assert send(a, action="remove", id=new_id)["error"] is None
    assert read(a)["contacts"] == read(b)["contacts"] == []
