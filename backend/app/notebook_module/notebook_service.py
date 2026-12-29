import json
import re
import sqlite3
from threading import Lock

from app.llm_module.animation_svg import safe_animation
from app.llm_module.figure import safe_svg
from app.llm_module.llm_service import ModelError, PictureService
from app.question_module.question_service import content_version
from app.upload_module import upload_dao

from . import notebook_dao
from .notebook_model import ListQuery, RecordEdit, ReviewChange, StemEdit


def overview() -> dict:
    """从同一批学科计数累加全局进度，释放读锁后处理配图。"""
    with upload_dao.database() as db:
        rows, recent = notebook_dao.overview(db)
    counts = {
        key: sum(row[key] for row in rows)
        for key in ("total", "pending", "reviewing", "mastered")
    }
    return {
        "counts": counts,
        "subjects": [dict(row) for row in rows],
        "recent": [card(row) for row in recent],
    }


def question_page(query: ListQuery) -> dict:
    """仅处理当前页的完整题干和独立配图，保留全量统计。"""
    with upload_dao.database() as db:
        page = notebook_dao.question_page(db, query)
    page["items"] = [card(row) for row in page["items"]]
    return page


def card(row: sqlite3.Row) -> dict:
    """保留公式原文，沿用审核的静态 SVG 白名单，收录时间明确标为 UTC。"""
    return {
        **row,
        "svg": safe_svg(row["svg"]),
        "tags": notebook_dao.split_tags(row["tags"]),
        "create_time": row["create_time"].replace(" ", "T") + "Z",
    }


class MissingQuestion(Exception):
    """复习目标已不存在。"""


class ReviewConflict(Exception):
    """用户看到的状态已过期，异常参数携带本次写锁下的真实状态。"""


def review(change: ReviewChange) -> dict:
    """标熟、再复习、首次展开和撤销共用条件更新，提交后返回生效的前后状态。"""
    with upload_dao.database() as db:
        db.execute("BEGIN IMMEDIATE")
        revision = notebook_dao.change_status(db, change)
        if revision is None:
            current = notebook_dao.review_state(db, change.id)
            if current is None:
                raise MissingQuestion
            raise ReviewConflict(dict(current))
    return {**change.model_dump(), "review_revision": revision}


def delete_question(question_id: int) -> None:
    """在同一事务删除题目并复位原图，缺题时不再操作其历史来源。"""
    with upload_dao.database() as db:
        if not notebook_dao.delete_question(db, question_id):
            raise MissingQuestion


class ContentConflict(Exception):
    """题干、答案、解析或配图已改变。"""


def current_material(db: sqlite3.Connection, question_id: int, version: str) -> dict:
    """按主键读取素材并核对版本，禁止借原图编号定位重新识别的题。"""
    row = notebook_dao.lesson_material(db, question_id)
    if row is None:
        raise MissingQuestion
    if content_version(row) != version:
        raise ContentConflict
    return dict(row)


def save_stem(edit: StemEdit, version: str) -> dict:
    """在同一写锁内核对内容并更新题干，不改动审核其他字段与配图。"""
    with upload_dao.database() as db:
        db.execute("BEGIN IMMEDIATE")
        material = current_material(db, edit.id, version)
        notebook_dao.update_stem(db, edit.id, edit.question_text)
    material["question_text"] = edit.question_text
    return {"id": edit.id, "content_version": content_version(material)}


def save_record(edit: RecordEdit) -> dict:
    """独立保存本题个人记录，缺题不插入。"""
    with upload_dao.database() as db:
        if not notebook_dao.update_record(db, edit.id, edit.record_text):
            raise MissingQuestion
    return {"id": edit.id}


_generating: set[int] = set()
_generation_lock = Lock()


def animation(question_id: int, version: str, pictures: PictureService) -> dict:
    """优先复用同题缓存，事务外生成，复核版本并提交后再返回。"""
    with _generation_lock:
        if question_id in _generating:
            raise ModelError(409, "本题正在生成讲解，请勿重复提交")
        _generating.add(question_id)
    try:
        with upload_dao.database() as db:
            material = current_material(db, question_id, version)
        svg = safe_animation(material["svg_animation"])
        if svg is None:
            generated = generate_animation(material, pictures)
            with upload_dao.database() as db:
                db.execute("BEGIN IMMEDIATE")
                current = current_material(db, question_id, version)
                svg = safe_animation(current["svg_animation"])
                if svg is None:
                    svg = generated
                    notebook_dao.save_animation(db, question_id, svg)
        return {"id": question_id, "content_version": version, "svg_animation": svg}
    finally:
        with _generation_lock:
            _generating.remove(question_id)


def generate_animation(material: dict, pictures: PictureService) -> str:
    """仅序列化本题四项原值，提取单个协议外壳内的完整动画。"""
    if not (material["analysis"] or "").strip():
        raise ModelError(422, "请先在题目审核页补充解析")
    user_prompt = json.dumps(
        {
            "task": "请为上述题目制作 SVG 动画讲解。",
            "data": {
                "questionText": material["question_text"],
                "answerText": material["answer_text"],
                "analysis": material["analysis"],
                "figureSvg": material["svg"],
            },
        },
        ensure_ascii=False,
        separators=(",", ":"),
    )
    result = pictures.generate_animation(user_prompt)
    match = re.fullmatch(r"<svg_animation>(.*)</svg_animation>", result.strip(), re.DOTALL)
    svg = safe_animation(match[1].strip()) if match else None
    if svg is None:
        raise ModelError(502, "未取得完整、安全的 SVG 动画讲解，请手动重试")
    return svg
