import json

import pytest
from conftest import login
from fastapi.testclient import TestClient
from PIL import Image

from app.main import app
from app.subjects.math.papers import bank, storage
from app.subjects.math.papers.documents import document


def snapshot(number, text, source="ark", kind="text"):
    blocks = [
        {"kind": kind, "text": text, "uncertain": []},
        {"kind": "subquestion", "text": "（1）求面积。"},
        {"kind": "subquestion", "text": "（2）比较面积。"},
    ]
    doc, _ = document(blocks, {})
    return {
        "editor": bank.pack({"source": source, "number": number, "blocks": blocks}),
        "document": bank.pack(doc),
    }


@pytest.mark.parametrize(
    ("number", "text", "expected"),
    [
        ("17", "17. 如图，求面积。", "如图，求面积。"),
        ("24", "24． 选择正确的结果。", "选择正确的结果。"),
        ("105", "105、请填写结果。", "请填写结果。"),
        ("3", "第 3 题：3.5 米是多少厘米？", "3.5 米是多少厘米？"),
        ("7", "7.5 米长的木棒", None),
        ("7", "7．5 米长的木棒", None),
        ("7", "7. 5 米是什么数量？", None),
        ("7", "7 千克大米", None),
        ("7", "7. 千克是质量单位。", None),
        ("7", "7米", None),
        ("7", "7＋8 等于几？", None),
        ("7", "7、8、9 的平均数", None),
        ("7", "7. 未知开头保留", None),
        ("7", "17. 如图，求面积。", None),
        ("7", "第 17 题：如图。", None),
        ("7", "第7题的答案是什么？", None),
        ("1", "（1）请填空。", None),
        ("2", "（2）计算：1+2。", None),
        ("", "7. 如图，求面积。", None),
        ("7", "如图，求面积。", None),
        ("7", "7.如图，求面积。", None),
        ("7", "第7题：", None),
    ],
)
def test_only_unambiguous_main_label(number, text, expected):
    raw = snapshot(number, text)
    original = raw.copy()
    e, d = bank.display_version(raw)
    assert e["number"] == number and e["blocks"][0]["text"] == (expected or text)
    assert d["blocks"][0]["nodes"][0]["value"] == (expected or text)
    assert e["blocks"][1:] == json.loads(raw["editor"])["blocks"][1:]
    assert d["blocks"][1:] == json.loads(raw["document"])["blocks"][1:]
    assert bank.display_editor(raw["editor"]) == e  # 重试候选也只投影当前读取值。
    assert raw == original


@pytest.mark.parametrize(
    ("source", "kind"),
    [
        ("manual", "text"),
        ("other", "text"),
        ("ark", "subquestion"),
        ("ark", "option"),
        ("ark", "formula"),
    ],
)
def test_other_sources_or_blocks_never_reinterpreted(source, kind):
    raw = snapshot("7", "7. 如图，求面积。", source, kind)
    assert bank.display_version(raw) == (
        json.loads(raw["editor"]),
        json.loads(raw["document"]),
    )


def test_two_source_ids_and_immutable_versions(tmp_path):
    import hashlib

    with TestClient(app) as c:
        login(c)
        owner = hashlib.sha256(c.cookies.get("paper_library").encode()).hexdigest()
        paper = "1" * 32
        folder = tmp_path / paper
        folder.mkdir()
        Image.new("RGB", (201, 201), "white").save(folder / "page.png")
        path = "/api/subjects/math/papers/" + paper
        with storage.database() as db:
            db.execute(
                "INSERT INTO papers(id,owner,digest,name,size,rotation,stage) VALUES(?,?,'test','合成.png',1,0,'ready')",
                (paper, owner),
            )
            for i, text in enumerate(("7. 如图，求面积。", "7.5 米是多长？")):
                e = json.loads(snapshot("7", text)["editor"])
                e.update(category="其他", box=[0, i / 2, 1, (i + 1) / 2])
                if i == 0:
                    e["blocks"].insert(
                        1, {"kind": "figure", "box": [0.1, 0.1, 0.4, 0.4], "file": ""}
                    )
                bank.new_source(db, tmp_path, owner, paper, i, e)
            before = [
                tuple(r)
                for r in db.execute(
                    "SELECT id,editor,document FROM question_versions ORDER BY rowid"
                )
            ]
        q1, q2 = c.get(path).json()["questions"]
        assert (
            q1["id"] != q2["id"]
            and q1["blocks"][0]["text"] == "如图，求面积。"
            and q2["blocks"][0]["text"] == "7.5 米是多长？"
        )
        assert (
            c.post(
                path + "/mistakes",
                json={
                    "questions": [
                        {"id": q["id"], "versionId": q["versionId"]} for q in (q1, q2)
                    ]
                },
            ).json()["added"]
            == 2
        )
        for q in (q1, q2):
            assert (
                c.get("/api/subjects/math/questions/" + q["id"]).json()["document"]
                == q["document"]
            )
        assert {
            x["id"] for x in c.get("/api/subjects/math/mistakes").json()["items"]
        } == {q1["id"], q2["id"]}
        with storage.database() as db:
            assert [
                tuple(r)
                for r in db.execute(
                    "SELECT id,editor,document FROM question_versions ORDER BY rowid"
                )
            ] == before
