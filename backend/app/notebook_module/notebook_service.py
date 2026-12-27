import sqlite3

from app.llm_module.figure import safe_svg
from app.upload_module import upload_dao

from . import notebook_dao
from .notebook_model import ListQuery, ReviewChange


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
        previous = notebook_dao.change_status(db, change)
        if previous is None:
            raise MissingQuestion
        if previous != change.from_status:
            raise ReviewConflict(previous)
    return {"id": change.id, "from_status": previous, "to_status": change.to_status}


def delete_question(question_id: int) -> None:
    """在同一事务删除题目并复位原图，缺题时不再操作其历史来源。"""
    with upload_dao.database() as db:
        if not notebook_dao.delete_question(db, question_id):
            raise MissingQuestion
