import sqlite3
from collections.abc import Iterator
from dataclasses import fields

from .question_model import Question

# 建表、追加列和定位待回填字段共用同一份列定义。
CONTEXT_COLUMNS = {
    "difficulty_stars": """INTEGER CHECK (difficulty_stars IS NULL OR
        (typeof(difficulty_stars) = 'integer' AND difficulty_stars BETWEEN 1 AND 5))""",
    "sub_questions": "TEXT",
    "question_text": "TEXT",
    "answer_text": "TEXT",
    "analysis": "TEXT",
}


def ensure_schema(db: sqlite3.Connection) -> None:
    """在调用方的初始化事务中新建题目表或仅追加缺失的解析列。"""
    definitions = ", ".join(f"{name} {sql}" for name, sql in CONTEXT_COLUMNS.items())
    # 原图可独立删除，origin_id 仅保留来源编号。
    db.execute(f"""CREATE TABLE IF NOT EXISTS t_question(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        origin_id BIGINT NOT NULL UNIQUE,
        subject VARCHAR,
        tags VARCHAR,
        context TEXT NOT NULL,
        svg TEXT,
        create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        {definitions})""")
    columns = {row[1] for row in db.execute("PRAGMA table_info(t_question)")}
    if {field.name for field in fields(Question)} - CONTEXT_COLUMNS.keys() - columns:
        raise RuntimeError("题目表结构不兼容，请检查已有数据库")
    for name, sql in CONTEXT_COLUMNS.items():
        if name not in columns:
            db.execute(f"ALTER TABLE t_question ADD COLUMN {name} {sql}")


def incomplete_questions(
    db: sqlite3.Connection,
) -> Iterator[tuple[int, int, str, tuple[str, ...]]]:
    """按主键分批读取有空列的历史题目；读完一批再交给调用方更新。"""
    flags = [f"{name} IS NULL" for name in CONTEXT_COLUMNS]
    after_id = None
    while True:
        seek = "AND id > ?" if after_id is not None else ""
        rows = db.execute(
            f"""SELECT id, origin_id, context, {', '.join(flags)} FROM t_question
                WHERE ({' OR '.join(flags)}) AND typeof(context) = 'text' {seek}
                ORDER BY id LIMIT 64""",
            (after_id,) if after_id is not None else (),
        ).fetchall()
        if not rows:
            return
        for key, origin_id, context, *nulls in rows:
            missing = tuple(name for name, empty in zip(CONTEXT_COLUMNS, nulls) if empty)
            yield key, origin_id, context, missing
        after_id = rows[-1][0]


def fill_missing(
    db: sqlite3.Connection, key: int, question: Question, missing: tuple[str, ...]
) -> None:
    """在初始化写锁内只更新历史行中为空且能从原文提取的列。"""
    values = {
        name: getattr(question, name)
        for name in CONTEXT_COLUMNS
        if name in missing and getattr(question, name) is not None
    }
    if values:
        assignments = ", ".join(f"{name} = :{name}" for name in values)
        db.execute(
            f"UPDATE t_question SET {assignments} WHERE id = :id", {**values, "id": key}
        )


def save_question(db: sqlite3.Connection, question: Question) -> None:
    """在调用方的完成事务中插入题目原文及解析结果，禁止覆盖已有题目。"""
    result = db.execute(
        """INSERT INTO t_question(origin_id, subject, tags, context, svg,
                                  difficulty_stars, sub_questions, question_text, answer_text, analysis)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            question.origin_id,
            question.subject,
            question.tags,
            question.context,
            question.svg,
            question.difficulty_stars,
            question.sub_questions,
            question.question_text,
            question.answer_text,
            question.analysis,
        ),
    )
    if result.rowcount != 1:
        raise sqlite3.IntegrityError("题目写入未完成")
