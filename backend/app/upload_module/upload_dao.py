import os
import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path

from .upload_model import OriginalQuestion


def root() -> Path:
    return Path(os.getenv("XINGYA_VISION_DIR", Path.home() / ".xingya" / "ark-vision"))


@contextmanager
def database():
    with closing(sqlite3.connect(root() / "vision.sqlite3", timeout=10)) as db, db:
        db.row_factory = sqlite3.Row
        yield db


def initialize() -> None:
    root().mkdir(mode=0o700, parents=True, exist_ok=True)
    if (root() / "papers.sqlite3").exists():
        raise RuntimeError("请使用独立目录，禁止访问或迁移旧试卷库")
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""CREATE TABLE IF NOT EXISTS t_original_question(
            question_id INTEGER PRIMARY KEY AUTOINCREMENT, image BLOB NOT NULL,
            create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)""")
        check_columns(db)
        db.execute("""CREATE INDEX IF NOT EXISTS original_recent
            ON t_original_question(create_time DESC, question_id DESC)""")
        check_index(db)


def check_columns(db: sqlite3.Connection) -> None:
    columns = [
        tuple(row[1:]) for row in db.execute("PRAGMA table_info(t_original_question)")
    ]
    if columns != [
        ("question_id", "INTEGER", 0, None, 1),
        ("image", "BLOB", 1, None, 0),
        ("create_time", "TEXT", 1, "CURRENT_TIMESTAMP", 0),
    ]:
        raise RuntimeError("原图表结构不兼容，请检查已有数据库")


def check_index(db: sqlite3.Connection) -> None:
    index = db.execute("""SELECT "unique",partial FROM pragma_index_list('t_original_question')
                          WHERE name='original_recent'""").fetchone()
    keys = [
        row[2:4] for row in db.execute("PRAGMA index_xinfo(original_recent)") if row[5]
    ]
    if not index or any(index) or keys != [("create_time", 1), ("question_id", 1)]:
        raise RuntimeError("原图索引不兼容，请检查已有数据库")


def save_original(data: bytes) -> OriginalQuestion:
    with database() as db:
        key = db.execute(
            "INSERT INTO t_original_question(image) VALUES (?)", (data,)
        ).lastrowid
        created = db.execute(
            "SELECT create_time FROM t_original_question WHERE question_id=?", (key,)
        ).fetchone()[0]
    return OriginalQuestion(question_id=key, image=data, create_time=created)


def query_recent() -> list[OriginalQuestion]:
    with database() as db:
        rows = db.execute("""SELECT question_id,create_time,image FROM t_original_question
            ORDER BY create_time DESC,question_id DESC LIMIT 3""")
        return [OriginalQuestion(**row) for row in rows]
