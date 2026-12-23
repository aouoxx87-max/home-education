from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.main import app
from app.subjects.math.papers import bank, storage


@pytest.fixture(autouse=True)
def isolated_papers(tmp_path, monkeypatch):
    monkeypatch.setenv("XINGYA_VISION_DIR", str(tmp_path))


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
