import sqlite3
from dataclasses import fields

from .llm_model import Question


def initialize(db: sqlite3.Connection) -> None:
    """在原图库初始化事务中创建题目表，已有表不重建、不回填。"""
    # 原图可独立删除，origin_id 仅保留来源编号。
    db.execute("""CREATE TABLE IF NOT EXISTS t_question(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        origin_id BIGINT NOT NULL UNIQUE,
        subject VARCHAR,
        tags VARCHAR,
        context TEXT NOT NULL,
        svg TEXT,
        create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)""")
    columns = {row[1] for row in db.execute("PRAGMA table_info(t_question)")}
    if any(column.name not in columns for column in fields(Question)):
        raise RuntimeError("题目表结构不兼容，请检查已有数据库")


def save_question(db: sqlite3.Connection, question: Question) -> None:
    """在调用方的完成事务中插入一条题目，禁止覆盖已有结果。"""
    result = db.execute(
        """INSERT INTO t_question(origin_id,subject,tags,context,svg)
           VALUES (?,?,?,?,?)""",
        (
            question.origin_id,
            question.subject,
            question.tags,
            question.context,
            question.svg,
        ),
    )
    if result.rowcount != 1:
        raise sqlite3.IntegrityError("题目写入未完成")
