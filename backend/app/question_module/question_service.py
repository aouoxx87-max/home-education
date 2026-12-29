import hashlib
import json
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from threading import Lock
from typing import Never

from app.llm_module.animation_svg import safe_animation
from app.llm_module.figure import draw_upload, drawing_prompt, safe_svg
from app.llm_module.llm_service import ModelError, PictureService
from app.upload_module import upload_dao

from . import question_dao
from .question_model import Question, ReviewEdit


def extract_tag(context: str, name: str) -> str | None:
    """取第一对同名标签间的原文并去掉首尾空白，不解释 XML、Markdown 或公式。"""
    opening = f"<{name}>"
    start = context.find(opening)
    if start < 0:
        return None
    start += len(opening)
    end = context.find(f"</{name}>", start)
    if end < 0:
        return None
    return context[start:end].strip() or None


def reject_json_constant(value: str) -> Never:
    """拒绝 Python JSON 解码器默认接受、但 JSON 标准不允许的 NaN 和 Infinity。"""
    raise ValueError(value)


def json_array_text(value: str | None) -> str | None:
    """只校验小问是否为 JSON 数组，存储原始数组文本，不重新编码中文或反斜杠。"""
    if value is None or not value.startswith("["):
        return None
    try:
        json.loads(value, parse_int=str, parse_constant=reject_json_constant)
    except (ValueError, RecursionError):
        return None
    return value


def parse_question(origin_id: int, context: str) -> Question:
    """构造带完整原文的题目；各标签独立解析，未提供或无效的字段为 None。"""
    stars = extract_tag(context, "difficulty_stars")
    return Question(
        origin_id=origin_id,
        context=context,
        subject=extract_tag(context, "subject"),
        tags=extract_tag(context, "knowledge_points"),
        difficulty_stars=int(stars) if stars in ("1", "2", "3", "4", "5") else None,
        sub_questions=json_array_text(extract_tag(context, "sub_questions")),
        question_text=extract_tag(context, "question_text"),
        answer_text=extract_tag(context, "answer_text"),
        analysis=extract_tag(context, "analysis"),
    )


def initialize(db: sqlite3.Connection) -> None:
    """复用启动事务完成加列及历史回填，不请求模型，也不改动原图或已有值。"""
    question_dao.ensure_schema(db)
    for key, origin_id, context, missing in question_dao.incomplete_questions(db):
        question_dao.fill_missing(db, key, parse_question(origin_id, context), missing)


class ReviewMissing(Exception):
    """题目或关联原图不存在，消息仅包含固定的提示文案。"""


class ReviewConflict(Exception):
    """原图已绑定另一道题，旧稿不能保存到新题。"""


def query_question(origin_id: int) -> dict:
    """读取审核字段、静态配图及提示词来源，不返回完整 context。"""
    with upload_dao.database() as db:
        row = question_dao.query_review(db, origin_id)
    if row is None:
        raise ReviewMissing("暂无识别结果")
    item = dict(row)
    context = item.pop("prompt_context")
    # 版本必须基于库中原值，先算版本再去除 SVG 外围空白或隐藏不安全的图。
    item["figure_version"] = figure_version(item)
    item["content_version"] = content_version(item)
    item["user_prompt"], item["prompt_source"] = review_prompt(
        item["user_prompt"], context, item["question_text"]
    )

    item["svg_animation"] = safe_animation(item["svg_animation"])
    item["svg"] = safe_svg(item["svg"])
    return item


def original_image(origin_id: int) -> bytes:
    """仅在用户对照时读取原图，允许只保留题目。"""
    with upload_dao.database() as db:
        row = question_dao.query_image(db, origin_id)
    if row is None:
        raise ReviewMissing("暂无识别结果")
    if row["image"] is None:
        raise ReviewMissing("原图已删除")
    return row["image"]


def save_review(edit: ReviewEdit) -> dict[str, int]:
    """在短事务内更新同一题，提交成功后返回双编号回执。"""
    with upload_dao.database() as db:
        db.execute("BEGIN IMMEDIATE")
        key = question_dao.update_review(db, edit)
        if key is None:
            if question_dao.review_exists(db, edit.origin_id):
                raise ReviewConflict("原图已生成另一道题，请重新打开审核页")
            raise ReviewMissing("暂无识别结果")
    return {"id": key, "origin_id": edit.origin_id}


def review_prompt(
    recorded: str | None, context: str | None, saved: str
) -> tuple[str, str]:
    """真实记录优先，旧题仅在响应中按识别题干、已保存题干的顺序生成默认值。"""
    if recorded is not None:
        return recorded, "recorded"
    original = extract_tag(context, "question_text") if context else None
    text = original or saved
    if not text.strip():
        return "", "empty"
    return drawing_prompt(text), "default"


def figure_version(item: dict | sqlite3.Row) -> str:
    """只对配图及其绑定生成版本，独立保存正文不使绘图版本失效。"""
    values = [item[name] for name in ("id", "origin_id", "svg", "user_prompt")]
    return hashlib.sha256(json.dumps(values, default=str).encode()).hexdigest()


class DrawingConflict(Exception):
    """同题已在生成，或生成依据的题图绑定已改变。"""


# 存储目录由单个应用进程独占。集合锁只保护认领和释放，不串行化模型调用。
_drawing_lock = Lock()
_drawing_ids: set[int] = set()


@contextmanager
def claim_drawing(origin_id: int) -> Iterator[None]:
    """非阻塞认领本题，在异常和正常返回时均释放。"""
    with _drawing_lock:
        if origin_id in _drawing_ids:
            raise DrawingConflict("本题正在生成配图，请勿重复提交")
        _drawing_ids.add(origin_id)
    try:
        yield
    finally:
        with _drawing_lock:
            _drawing_ids.remove(origin_id)


def regenerate(
    origin_id: int, user_prompt: str, version: str | None, pictures: PictureService
) -> dict:
    """在事务外绘图，提交前复核快照，成功提交后仅返回配图相关字段。"""
    from app.upload_module.upload_service import image_type

    with claim_drawing(origin_id):
        previous = drawing_source(origin_id, version)
        image = previous["image"]
        _, mime = image_type(image)
        svg = draw_upload(pictures, image, mime, user_prompt)
        if svg is None:
            raise ModelError(422, "未返回可用的安全配图，请调整提示词")
        with upload_dao.database() as db:
            if not question_dao.replace_drawing(db, previous, svg, user_prompt):
                raise DrawingConflict("原图已删除或配图已变化，请刷新后核对")
        result = {
            "id": previous["id"],
            "origin_id": origin_id,
            "svg": svg,
            "user_prompt": user_prompt,
            "prompt_source": "recorded",
        }
        return {**result, "figure_version": figure_version(result)}


def drawing_source(origin_id: int, version: str | None) -> sqlite3.Row:
    """在可能产生费用前拒绝缺题、缺图或陈旧版本，读取后立即释放连接。"""
    with upload_dao.database() as db:
        row = question_dao.drawing_snapshot(db, origin_id)
    if row is None:
        raise ReviewMissing("暂无识别结果")
    if row["image"] is None:
        raise ReviewMissing("原图已删除，无法重新生成配图")
    if version is not None and version != figure_version(row):
        raise DrawingConflict("配图已更新，请刷新后核对")
    return row


def content_version(item: dict | sqlite3.Row) -> str:
    """只绑定题号、讲解素材和模板，复习状态及个人记录不影响版本。"""
    values = [item[key] or "" for key in ("question_text", "analysis", "answer_text")]
    return hashlib.sha256(json.dumps(["smil-v1", item["id"], *values, item["svg"]], default=str).encode()).hexdigest()
