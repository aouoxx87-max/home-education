import io
import time

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw, ImageFont

from app.main import app
from app.subjects.math.papers import storage
from app.subjects.math.papers.recognition import divide, recognize

BASE = "/api/subjects/math/papers"


@pytest.fixture
def student():
    with TestClient(app) as client:
        assert client.get(BASE).status_code == 401
        client.post("/api/session", json={"account": "star", "password": "123456"})
        assert client.get(BASE).json() == []
        yield client
        client.delete("/api/session")


def sheet():
    page = Image.new("RGB", (1000, 750), "white")
    draw = ImageDraw.Draw(page)
    for i, text in enumerate(
        ["8.  45 + 32 =", "9.  (     )", "A. 20    B. 30   C. 40", "10.  12 + 24 ="]
    ):
        draw.text(
            (75, 75 + i * 135), text, font=ImageFont.load_default(54), fill="black"
        )
    data = io.BytesIO()
    page.save(data, "PNG")
    return data.getvalue()


def wait_for(client, path, stage):
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        paper = client.get(path).json()
        if paper["stage"] in ("ready", "failed"):
            assert paper["stage"] == stage
            return paper
        time.sleep(0.04)
    pytest.fail("识别超时")


def test_real_ocr_and_revision(student):
    data = sheet()
    files = {"file": ("试卷.png", data)}
    assert student.post(BASE + "?rotation=37", files=files).status_code == 422
    result = student.post(BASE + "?rotation=0", files=files).json()
    path = BASE + "/" + result["id"]
    assert student.post(BASE, files=files).json() == result
    paper = wait_for(student, path, "ready")
    questions = paper["questions"]
    assert [q["number"] for q in questions] == ["8", "9", "10"]
    assert questions[0]["blocks"][0]["kind"] == "formula"
    assert questions[0]["blocks"][0]["text"].replace(" ", "") == "45+32="
    assert [b["kind"] for b in questions[1]["blocks"]] == [
        "text",
        "option",
        "option",
        "option",
    ]
    assert student.get(path + "/files/original").content == data
    target = path + "/questions/0"
    change = dict(questions[0], confirm=False)
    change["blocks"].append(
        {"kind": "figure", "box": [0.1, 0.1, 0.5, 0.2], "file": "../bad"}
    )
    draft = student.put(target, json=change).json()["questions"][0]
    assert not draft["confirmed"]
    assert student.put(target, json=change).status_code == 409
    assert (
        student.put(
            target, json=dict(draft, confirm=True, box=[1, 0, 0, 1])
        ).status_code
        == 422
    )
    assert student.put(target, json=dict(draft, confirm=True)).json()["questions"][0][
        "confirmed"
    ]
    student.post(path + "/retry")
    assert student.get(BASE).json()[0]["pending"] == 2
    figure = path + "/files/" + draft["blocks"][1]["file"]
    assert student.get(figure).status_code == 200
    student.cookies.delete("paper_library")
    assert student.get(BASE).status_code == 401
    student.post("/api/session", json={"account": "star", "password": "123456"})
    assert student.get(BASE).json() == []
    for url in (path, figure, path + "/files/original"):
        assert student.get(url).status_code == 404
    assert student.put(target, json=change).status_code == 404
    assert student.post(path + "/retry").status_code == 404


def test_retry_after_interrupted_save(student, monkeypatch):
    assert student.post(BASE, files={"file": ("bad.png", b"abc")}).status_code == 422
    save = storage.save_figures

    def fail_second(folder, q):
        if q.number == "9":
            raise OSError("写入中断")
        save(folder, q)

    monkeypatch.setattr(storage, "save_figures", fail_second)
    path = (
        BASE
        + "/"
        + student.post(BASE, files={"file": ("retry.png", sheet())}).json()["id"]
    )
    assert len(wait_for(student, path, "failed")["questions"]) == 1
    monkeypatch.setattr(storage, "save_figures", save)
    student.post(path + "/retry")
    student.post(path + "/retry")
    assert len(wait_for(student, path, "ready")["questions"]) == 3


def test_stacked_fraction_in_reading_order():
    sheet = Image.new("RGB", (1000, 450), "white")
    d = ImageDraw.Draw(sheet)
    font = ImageFont.load_default(52)
    d.text((70, 155), "1.   18 +", font=font, fill="black")
    d.text((342, 155), "= (    )", font=font, fill="black")
    d.line((251, 182, 310, 182), fill="black", width=4)
    for top, num in ((130, "2"), (199, "5")):
        d.text((268, top), num, font=ImageFont.load_default(40), fill="black")
    page = np.array(sheet)
    q = recognize(page, divide(page)[0])
    assert "2/5" in [block.text for block in q.blocks if block.kind == "formula"]
