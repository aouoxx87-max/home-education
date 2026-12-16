import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.session import service


@pytest.fixture
def client():
    with TestClient(app) as test_client:
        yield test_client
    service.sessions.clear()


def test_login_and_logout(client):
    assert client.get("/api/session").json() is None
    result = client.post("/api/session", json={"account": "star", "password": "123456"})
    assert result.json() == {"name": "小星同学", "grade": "三年级"}
    assert "HttpOnly" in result.headers["set-cookie"]
    assert client.get("/api/session").json() == result.json()
    old_token = client.cookies["session"]
    assert client.delete("/api/session").status_code == 204
    assert "session" not in client.cookies
    client.cookies.set("session", old_token)
    assert client.get("/api/session").json() is None


@pytest.mark.parametrize(
    ("account", "password", "status"),
    [
        ("star", "错误", 401),
        ("其他", "123456", 401),
        ("", "123456", 422),
        ("star", 1, 422),
    ],
)
def test_reject_invalid_credentials(client, account, password, status):
    result = client.post(
        "/api/session", json={"account": account, "password": password}
    )
    assert result.status_code == status
    assert client.get("/api/session").json() is None


def test_expiration(client, monkeypatch):
    client.post("/api/session", json={"account": "star", "password": "123456"})
    later = service.monotonic() + service.SESSION_SECONDS
    monkeypatch.setattr(service, "monotonic", lambda: later)
    assert client.get("/api/session").json() is None
