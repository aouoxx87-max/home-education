"""仅合成输入、临时 SQLite 和替身 SDK；不读取固定图片或联网。"""
import base64
import json
import sqlite3
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from PIL import Image

from app.llm_module import figure, llm_service
from app.llm_module.animation_svg import safe_animation
from app.question_module import question_dao
from app.upload_module import upload_dao
from test_upload import CARD, STATES, checked, database, local_client, pic, save
from test_upload import offline as offline, recognition as recognition  # 复用临时目录与网络禁用夹具

TEXT = "<question_text>合成题干</question_text><analysis>合成解析</analysis>"
DRAW = TEXT + "<requires_image>true</requires_image>"
EMPTY = "没有识别出有效题目，本次未入库"
FIXTURES = Path(__file__).with_name("fixtures")
REGIONS = [{"x": 500, "y": 0, "w": 500, "h": 1000}]


def result(text):
    """模拟已完成的 SDK 文本响应。"""
    return SimpleNamespace(status="completed", output_text=text)


def detail(client, origin):
    """只读真实审核投影。"""
    return checked(client.get(f"/question/query?origin_id={origin}"), 200).json()


def synthetic_pair():
    """父图左红右蓝，裁图只保留右半蓝色，尺寸、像素内容和编码字节均不同。"""
    with Image.new("RGB", (8, 200), "red") as parent, BytesIO() as full, BytesIO() as part:
        parent.paste("blue", (4, 0, 8, 200))
        parent.save(full, "PNG")
        with parent.crop((4, 0, 8, 200)) as child:
            child.save(part, "PNG")
        return full.getvalue(), part.getvalue()


def submit_source(client, multi=False):
    """准备合成单卡或已分题的父卡，返回真实提交端点的调用函数。"""
    if not multi:
        origin = save(client, pic()).json()["question_id"]
        return origin, lambda: client.post(CARD + str(origin))
    image, cropped = synthetic_pair()
    parent = checked(client.post("/upload", data={"type": "multi"}, files={"image": image}), 201).json()["question_id"]
    row = dict(label="一", text="合成", regions=REGIONS, hasFigure=False, hasMistakeMark=False,
               isListening=False, unclear=False, partial=False)
    # 直接准备分题阶段的合成结果，SDK 次数只统计认领裁图之后的调用。
    with database() as db:
        db.execute("INSERT INTO t_multi_split VALUES (?,1,'ready',?,8,200)",
                   (parent, json.dumps({"quality": "clear", "questions": [row]})))
    item = dict(version=1, position=0, revision=0, attempt=0, regions=REGIONS)
    return parent, lambda: client.post(f"/multi/confirm?id={parent}",
                                       data={"item": json.dumps(item)}, files={"image": cropped})


def test_stale_review_cannot_replace_reidentified_question(recognition):
    """删除 A 并以同图重新入库 B；旧页连 B 的动画缓存也不能失效。"""
    sdk = recognition.client.responses.create
    sdk.return_value = result(TEXT)
    with local_client() as c:
        origin, identify = submit_source(c)
        checked(identify(), 200)
        a = detail(c, origin)["id"]
        draft = dict(id=a, origin_id=origin, tags=" 一， 二 ", question_text="", answer_text="", analysis="")
        for invalid in [0, -1, True, 1.5, "1", 2**63]:
            checked(c.post("/question/save", json={**draft, "id": invalid}), 400)
        missing = {k: v for k, v in draft.items() if k != "id"}
        assert "刷新" in checked(c.post("/question/save", json=missing), 400).json()["detail"]
        for text in ["同题已修改", ""]:
            assert checked(c.post("/question/save", json={**draft, "question_text": text}), 200).json() == {"id": a, "origin_id": origin}
            assert detail(c, origin)["question_text"] == text
        checked(c.delete(f"/notebook/delete?id={a}"), 204)
        checked(c.post("/question/save", json=draft), 404)
        sdk.return_value = result(TEXT + "<knowledge_points>B 标签</knowledge_points><answer_text>B 答案</answer_text>")
        checked(identify(), 200)
        svg = (FIXTURES / "persistent-set.svg").read_text().strip()
        with database() as db:
            db.execute("UPDATE t_question SET svg_animation=? WHERE origin_id=?", (svg, origin))
        b = detail(c, origin)
        assert b["id"] != a and b["svg_animation"] == svg
        checked(c.post("/question/save", json=draft), 409)
        assert detail(c, origin) == b and sdk.call_count == 2


def test_review_revision_migration_is_additive(tmp_path):
    """既有 reviewing 状态、字段与时间不重写；重复加列不复位版本。"""
    with sqlite3.connect(tmp_path / "legacy.sqlite3") as db:
        question_dao.ensure_schema(db)
        db.execute("ALTER TABLE t_question DROP COLUMN review_revision")
        db.execute("INSERT INTO t_question(origin_id,context,review_status) VALUES(7,'旧文','reviewing')")
        old = db.execute("SELECT * FROM t_question").fetchone()
        question_dao.ensure_schema(db)
        assert db.execute("SELECT * FROM t_question").fetchone() == (*old, 0)
        db.execute("UPDATE t_question SET review_revision=7")
        question_dao.ensure_schema(db)
        assert db.execute("SELECT * FROM t_question").fetchone() == (*old, 7)


def test_aba_undo_and_all_read_projections(recognition):
    """A 的版本 1 不能撤销 B 的版本 3，状态和内容版本独立。"""
    recognition.client.responses.create.return_value = result(TEXT)
    with local_client() as c:
        origin, identify = submit_source(c)
        checked(identify(), 200)
        item = detail(c, origin)
        key = item["id"]
        change = dict(id=key, from_status="pending", to_status="mastered")
        with patch("app.notebook_module.notebook_dao.change_status") as write:
            missing = checked(c.post("/notebook/review", json=change), 400)
            write.assert_not_called()
        assert missing.json()["detail"] == "缺少复习版本，请刷新并重新打开页面"
        assert detail(c, origin) == item
        for value in [-1, True, "0", 0.1]:
            checked(c.post("/notebook/review", json={**change, "review_revision": value}), 400)
        undo = {**change, "from_status": "mastered", "to_status": "pending"}
        for rev, body in enumerate([change, undo, change]):
            receipt = checked(c.post("/notebook/review", json={**body, "review_revision": rev}), 200).json()
            assert receipt == {**body, "review_revision": rev + 1}
        conflict = checked(c.post("/notebook/review", json={**undo, "review_revision": 1}), 409).json()
        assert (conflict["review_status"], conflict["review_revision"]) == ("mastered", 3)
        for snapshot in [detail(c, origin), c.get("/notebook/overview").json()["recent"][0],
                         c.get("/notebook/list").json()["items"][0]]:
            assert (snapshot["review_status"], snapshot["review_revision"]) == ("mastered", 3)
        assert detail(c, origin)["content_version"] == item["content_version"]
        assert c.get(STATES).json()[0]["status"] == 2
        checked(c.delete(f"/notebook/delete?id={key}"), 204)
        checked(c.post("/notebook/review", json={**undo, "review_revision": 3}), 404)


@pytest.mark.parametrize("multi", [False, True])
@pytest.mark.parametrize("stage,expected_calls", [("识别编码后", 0), ("绘图编码后", 1), ("绘图已发", 2), ("未取消", 2)])
def test_claim_at_each_send_boundary(recognition, monkeypatch, multi, stage, expected_calls):
    """编码后删除拦截对应外发；SDK 已收到才删除则只丢弃迟到回执。"""
    sdk = recognition.client.responses.create
    with local_client() as c:
        parent, submit = submit_source(c, multi)
        ids = []
        identifying = upload_dao.is_identifying

        def check(key):
            """记录实际被检查的编号，仍用独立短连接读取。"""
            ids.append(key)
            return identifying(key)

        def encode(data, mime):
            """在指定阶段完成编码后删除原卡（含未完成裁图）。"""
            url = original_encode(data, mime)
            upload_dao.delete_original(parent)
            return url

        def respond(**kwargs):
            """模拟已经发出的绘图无法撤回。"""
            if sdk.call_count == 1:
                return result(DRAW)
            if stage == "绘图已发":
                upload_dao.delete_original(parent)
            return result('<svg><circle r="2"/></svg>')

        monkeypatch.setattr(upload_dao, "is_identifying", check)
        original_encode = llm_service.data_url
        if stage in ("识别编码后", "绘图编码后"):
            monkeypatch.setattr(llm_service if stage == "识别编码后" else figure, "data_url", encode)
        sdk.side_effect = respond
        checked(submit(), 200 if stage == "未取消" else 404)
        assert sdk.call_count == expected_calls
        if multi and stage == "未取消":
            full, crop = synthetic_pair()
            assert full != crop
            for call in sdk.call_args_list:  # 第一次识别、第二次自动配图，分别核对真实 SDK 输入。
                image, _ = call.kwargs["input"][1]["content"]
                prefix, encoded = image["image_url"].split(",", 1)
                assert prefix == "data:image/png;base64"
                assert base64.b64decode(encoded, validate=True) == crop
        assert ids == [parent + int(multi)] * (1 if stage == "识别编码后" else 2)
        with database() as db:
            assert db.execute("SELECT count(*) FROM t_question").fetchone()[0] == int(stage == "未取消")


def test_claim_cancelled_without_deleting_original(recognition, monkeypatch):
    """编码完成时认领已复位，原图仍在也不得发起识别。"""
    with local_client() as c:
        origin, submit = submit_source(c)
        encode = llm_service.data_url

        def cancel(data, mime):
            """在替身的发送边界模拟状态 1→0。"""
            url = encode(data, mime)
            with database() as db:
                upload_dao.finish(db, origin, 0)
            return url

        monkeypatch.setattr(llm_service, "data_url", cancel)
        assert "取消" in checked(submit(), 404).json()["detail"]
        assert c.get(STATES).json()[0]["status"] == 0
        recognition.client.responses.create.assert_not_called()


@pytest.mark.parametrize("failure", [sqlite3.OperationalError, OSError])
def test_auto_drawing_guard_storage_error(recognition, monkeypatch, failure):
    """自动绘图不能吞掉第二次发前短读故障，也不能当 SDK 502。"""
    sdk = recognition.client.responses.create
    sdk.return_value = result(DRAW)
    with local_client() as c:
        origin, submit = submit_source(c)
        guard = iter([True, failure("synthetic")])

        def check(key):
            """识别发前成功，自动绘图发前存储故障。"""
            assert key == origin
            value = next(guard)
            if isinstance(value, Exception):
                raise value
            return value

        monkeypatch.setattr(upload_dao, "is_identifying", check)
        assert "存储" in checked(submit(), 500).json()["detail"]
        assert sdk.call_count == 1 and c.get(STATES).json()[0]["status"] == 0
        checked(c.get(f"/question/query?origin_id={origin}"), 404)


@pytest.mark.parametrize("multi", [False, True])
def test_empty_is_not_a_question(recognition, multi):
    """元信息及空白三栏不能入库或配图；原图和已认领裁图保留供手动重试。"""
    sdk = recognition.client.responses.create
    sdk.return_value = result("<question_text> \n </question_text><analysis>　</analysis><requires_image>true</requires_image>")
    with local_client() as c:
        key, submit = submit_source(c, multi)
        assert checked(submit(), 502).json()["detail"] == EMPTY
        if multi:
            row = c.get(f"/multi/query?id={key}").json()["questions"][0]
            assert row["status"] == 0 and row["attempt"] == 1 and row["origin_id"] != key
        else:
            assert c.get(STATES).json()[0]["status"] == 0
        assert c.get("/notebook/overview").json()["counts"]["total"] == 0
        assert sdk.call_count == 1


@pytest.mark.parametrize("tag", ["question_text", "answer_text", "analysis"])
def test_one_nonempty_field_is_enough(recognition, tag):
    """任一正文有效仍可入库。"""
    recognition.client.responses.create.return_value = result(f"<{tag}>有效</{tag}>")
    with local_client() as c:
        origin, submit = submit_source(c)
        checked(submit(), 200)
        assert detail(c, origin)[tag] == "有效"


@pytest.mark.parametrize("name", ["persistent-set", "local-marker"])
def test_generated_and_cached_animation(recognition, name):
    """同一合成 SVG 首次生成、详情读取和显式缓存请求；后两次零模型调用。"""
    svg = (FIXTURES / (name + ".svg")).read_text().strip()
    assert safe_animation(svg) == svg  # 两份正常样例都满足真实入库条件。
    sdk = recognition.client.responses.create
    sdk.side_effect = [result(TEXT), result(f"<svg_animation>{svg}</svg_animation>")]
    with local_client() as c:
        origin, submit = submit_source(c)
        checked(submit(), 200)
        item = detail(c, origin)
        args = dict(json={"id": item["id"]}, headers={"If-Match": '"' + item["content_version"] + '"'})
        assert checked(c.post("/notebook/animation", **args), 200).json()["svg_animation"] == svg
        sdk.reset_mock()
        assert detail(c, origin)["svg_animation"] == svg
        assert checked(c.post("/notebook/animation", **args), 200).json()["svg_animation"] == svg
        sdk.assert_not_called()


@pytest.mark.parametrize("fragment", ['<g onclick=""/>', '<script/>', '<line marker-end="url(other.svg#arrow)"/>'])
def test_cached_scene_rejects_disallowed_input(fragment):
    """只校验字符串白名单，不执行脚本/事件或访问资源；合法底稿与单一违规属性分开。"""
    svg = (FIXTURES / "local-marker.svg").read_text().strip()
    assert safe_animation(svg) == svg
    assert safe_animation(svg.replace("</svg>", fragment + "</svg>")) is None
