import io
import sys
import time
from threading import Event

import pytest
from conftest import login
from fastapi.testclient import TestClient
from PIL import Image
from test_vision import candidate, parse

from app.main import app
from app.subjects.math.papers import storage, vision

BASE = "/api/subjects/math/papers"


@pytest.fixture
def student():
    with TestClient(app) as c:
        assert c.get(BASE).status_code == 401
        login(c)
        yield c


def send(c, **overrides):
    data = {"consent": "send-to-ark", "requestId": "request-1"}
    data.update(overrides)
    buf = io.BytesIO()
    Image.new("RGB", (401, 303), "yellow").save(buf, "PNG")
    return c.post(
        BASE, data=data, files={"file": ("synthetic.png", buf.getvalue(), "image/png")}
    )


def done(c, path):
    for _ in range(500):
        p = c.get(path).json()
        if p["stage"] in ("failed", "ready"):
            return p
        time.sleep(0.01)
    pytest.fail("未完成")


def retry(c, path, attempt):
    return c.post(path + "/retry", json={"attempt": attempt, "consent": "send-to-ark"})


def test_consent_concurrency_isolation_and_revisions(student, monkeypatch):
    calls = []
    gate = Event()

    def model(page, mode):
        calls.append(mode)
        gate.wait(3)
        return parse(candidate())

    monkeypatch.setattr(vision, "transcribe", model)
    c = student
    assert send(c, consent="no").status_code == 422 and not calls
    path = BASE + "/" + send(c).json()["id"]
    assert c.get(path).status_code == 200
    assert send(c).json()["id"] == path.rsplit("/", 1)[1]
    assert (
        c.post(path + "/retry").status_code == 422
        and retry(c, path, 1).status_code == 409
    )
    gate.set()
    p = done(c, path)
    assert p["stage"] == "ready" and calls == ["page"]
    q = p["questions"][0]
    target = path + "/questions/0"
    aid = q["blocks"][1]["assetId"]
    asset = "/api/subjects/math/assets/" + aid
    assert Image.open(io.BytesIO(c.get(asset).content)).size == (229, 116)
    assert q["document"]["blocks"][1]["assetId"] == aid
    q["blocks"].reverse()
    q["blocks"][0]["box"] = [0.1, 0.2, 0.5, 0.4]
    q["blocks"][1]["text"] = "人工保留"
    saved = c.put(target, json=dict(q, confirm=True))
    assert saved.status_code == 200
    assert c.put(target, json=dict(q, confirm=True)).status_code == 409
    r = saved.json()["questions"][0]
    qsel = {"questions": [{"id": r["id"], "versionId": r["versionId"]}]}
    assert c.post(path + "/mistakes", json=qsel).json()["added"] == 1
    assert retry(c, path, 1).status_code == 202 and retry(c, path, 1).status_code == 409
    p = done(c, path)
    assert (
        len(p["alternatives"]) == 1
        and len(p["questions"]) == 1
        and p["questions"][0] == r
    )
    assert c.post(path + "/mistakes", json=qsel).json() == {"added": 0, "existing": 1}
    assert c.post(path + "/questions", json={"count": 1}).status_code == 201
    assert c.post(path + "/questions", json={"count": 1}).status_code == 409
    for mod in (
        "cv2",
        "rapidocr_onnxruntime",
        "app.subjects.math.papers.images",
        "app.subjects.math.papers.recognition",
    ):
        assert mod not in sys.modules
    c.cookies.clear()
    login(c)
    for url in (path, asset, path + "/files/page.png", path + "/files/original"):
        assert c.get(url).status_code == 404
    assert retry(c, path, 2).status_code == 404


def test_failure_recovery_cooldown_and_restart(student, monkeypatch):
    calls = []

    def failure(*_):
        calls.append(1)
        raise vision.Fault("rate_limit", "限流", 3)

    monkeypatch.setattr(vision, "transcribe", failure)
    c = student
    path = BASE + "/" + send(c).json()["id"]
    p = done(c, path)
    assert p["error_code"] == "rate_limit" and retry(c, path, 1).status_code == 429
    assert c.get(path + "/files/page.png").headers["content-type"] == "image/png"
    assert c.post(path + "/questions", json={"count": 0}).status_code == 201
    with storage.database() as db:
        db.execute("UPDATE papers SET stage='read',retry_after=0")
    storage.initialize()
    p = c.get(path).json()
    assert p["error_code"] == "interrupted" and calls == [1]
    monkeypatch.setattr(vision, "transcribe", lambda *_: parse(candidate()))
    assert retry(c, path, 1).status_code == 202
    assert len(done(c, path)["alternatives"]) == 1


def test_missing_figure_requires_review(student, monkeypatch):
    q = candidate()
    q["figures"] = []
    monkeypatch.setattr(vision, "transcribe", lambda *_: parse(q))
    c = student
    path = BASE + "/" + send(c).json()["id"]
    q = done(c, path)["questions"][0]
    assert q["needsReview"]
    body = {"questions": [{"id": q["id"], "versionId": q["versionId"]}]}
    assert c.post(path + "/mistakes", json=body).status_code == 409
    assert c.put(path + "/questions/0", json=dict(q, confirm=True)).status_code == 422
    assert (
        c.put(
            path + "/questions/0", json=dict(q, confirm=True, reviewed=True)
        ).status_code
        == 200
    )


def test_reorder_is_stable_and_rejects_stale_edits(student, monkeypatch):
    a = candidate()
    b = dict(
        candidate(),
        id="other",
        number=a["number"],
        bbox=[0, 0, 1000, 99],
        blocks=[{"kind": "text", "text": "另一主问题"}],
        figures=[],
    )
    monkeypatch.setattr(vision, "transcribe", lambda *_: parse(a, b))
    c = student
    path = BASE + "/" + send(c).json()["id"]
    first, second = done(c, path)["questions"]
    move = {"order": [first["id"], second["id"]], "id": first["id"], "direction": 1}
    assert (
        c.post(path + "/order", json=move).json()["questions"][1]["id"] == first["id"]
    )
    assert c.post(path + "/order", json=move).status_code == 409
    assert (
        c.put(path + "/questions/0", json=dict(first, confirm=False)).status_code == 409
    )
