import json
import sqlite3
from typing import Never

from app.llm_module.figure import svg_error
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


def query_question(origin_id: int) -> dict:
    """返回审核原文和通过静态筛选的配图，不从 context 恢复或补图。"""
    with upload_dao.database() as db:
        row = question_dao.query_review(db, origin_id)
    if row is None:
        raise ReviewMissing("暂无识别结果")
    item = dict(row)
    svg = item["svg"]
    if not isinstance(svg, str) or svg_error(svg.strip()):
        item["svg"] = None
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
        key = question_dao.update_review(db, edit)
        if key is None:
            raise ReviewMissing("暂无识别结果")
    return {"id": key, "origin_id": edit.origin_id}
