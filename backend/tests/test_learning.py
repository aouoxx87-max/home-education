from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.main import app
from app.subjects.math.papers import bank, storage

BASE = "/api/subjects/math"


def login(client):
    client.post("/api/session", json={"account": "star", "password": "123456"})
    client.get(BASE + "/papers")


@pytest.fixture
def collection(tmp_path):
    import hashlib

    with TestClient(app) as c:
        login(c)
        owner = hashlib.sha256(c.cookies.get("paper_library").encode()).hexdigest()
        paper = uuid4().hex
        folder = tmp_path / paper
        folder.mkdir()
        Image.new("RGB", (400, 300), "white").save(folder / "page.png")
        with storage.database() as db:
            db.execute(
                "INSERT INTO papers(id,owner,digest,name,size,rotation,stage) VALUES(?,?,'synthetic','测试.png',100,0,'ready')",
                (paper, owner),
            )
            for i in range(4):
                q = {
                    "number": str(i + 1),
                    "category": "填空题",
                    "topic": "组合图形",
                    "box": [0.0, 0.0, 1.0, 1.0],
                    "blocks": [
                        {
                            "kind": "text",
                            "text": "风筝的总面积是 [blank:area] 平方分米。",
                            "uncertain": [],
                        }
                    ],
                }
                if i == 0:
                    q.update(
                        geometry={
                            "kind": "right-kite",
                            "legA": 7,
                            "legB": 3,
                            "unit": "dm",
                            "rightAngles": 2,
                            "congruent": True,
                        },
                        answers={"area": "21"},
                        explanation="7×3÷2=10.5，总面积21。",
                    )
                bank.new_source(db, tmp_path, owner, paper, i, q, confirmed=i == 0)
        yield c, paper, c.get(f"{BASE}/papers/{paper}").json()["questions"]


def select(c, paper, qs):
    return c.post(
        f"{BASE}/papers/{paper}/mistakes",
        json={"questions": [{k: q[k] for k in ("id", "versionId")} for q in qs]},
    )


def test_collect_grade_and_isolate(collection):
    c, paper, qs = collection
    with ThreadPoolExecutor(2) as pool:
        responses = list(pool.map(lambda _: select(c, paper, qs[:2]).json(), range(2)))
    assert {r["added"] for r in responses} == {0, 2}
    feed = c.get(BASE + "/mistakes").json()
    assert len(feed["items"]) == feed["total"] == 2
    assert "answers" not in str(feed) and "explanation" not in str(feed)
    q = qs[0]
    path = BASE + "/questions/" + q["id"]
    url = path + "/attempts"
    body = {
        "versionId": q["versionId"],
        "submissionId": "one",
        "answers": {"area": "20"},
    }
    assert c.post(url, json=body).json()["verdict"] == "incorrect"
    body["submissionId"] = "two"
    body["answers"]["area"] = "21"
    with ThreadPoolExecutor(2) as pool:
        assert all(
            r.json()["corrected"]
            for r in pool.map(lambda _: c.post(url, json=body), range(2))
        )
    assert (
        c.get(BASE + "/mistakes?status=corrected").json()["total"] == 1
        and c.get(path).json()["mastery"] == "unknown"
    )
    pic = BASE + "/assets/" + c.get(path).json()["snapshot"]
    assert c.get(pic).content.startswith(b"\x89PNG")
    with storage.database() as db:
        assert db.execute("SELECT COUNT(*) FROM question_attempts").fetchone()[0] == 2
    assert (
        c.post(
            BASE + "/questions/" + qs[1]["id"] + "/attempts",
            json=dict(body, submissionId="three", versionId=qs[1]["versionId"]),
        ).json()["verdict"]
        == "ungraded"
    )
    c.cookies.clear()
    login(c)
    assert (
        c.get(path).status_code
        == c.get(pic).status_code
        == c.post(url, json=body).status_code
        == select(c, paper, qs[:1]).status_code
        == 404
    )
    assert c.get(BASE + "/mistakes").json()["total"] == 0
