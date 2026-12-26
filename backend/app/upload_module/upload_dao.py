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
    """在同一写事务中初始化原图表、升级旧表并校验索引。"""
    root().mkdir(mode=0o700, parents=True, exist_ok=True)
    if (root() / "papers.sqlite3").exists():
        raise RuntimeError("请使用独立目录，禁止访问或迁移旧试卷库")
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""CREATE TABLE IF NOT EXISTS t_original_question(
            question_id INTEGER PRIMARY KEY AUTOINCREMENT, image BLOB NOT NULL,
            create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            status BIGINT DEFAULT 0)""")
        ensure_columns(db)
        db.execute("""CREATE INDEX IF NOT EXISTS original_recent
            ON t_original_question(create_time DESC, question_id DESC)""")
        check_index(db)


def ensure_columns(db: sqlite3.Connection) -> None:
    """仅为匹配旧结构的三列表补充状态列，拒绝其他不兼容结构。"""
    columns = [
        tuple(row[1:]) for row in db.execute("PRAGMA table_xinfo(t_original_question)")
    ]
    legacy = [
        ("question_id", "INTEGER", 0, None, 1, 0),
        ("image", "BLOB", 1, None, 0, 0),
        ("create_time", "TEXT", 1, "CURRENT_TIMESTAMP", 0, 0),
    ]
    if columns == legacy:
        db.execute("ALTER TABLE t_original_question ADD COLUMN status BIGINT DEFAULT 0")
    elif columns != [*legacy, ("status", "BIGINT", 0, "0", 0, 0)]:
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
    """保存原图并读取数据库生成的时间和默认状态。"""
    with database() as db:
        key = db.execute(
            "INSERT INTO t_original_question(image) VALUES (?)", (data,)
        ).lastrowid
        row = db.execute(
            "SELECT create_time,status FROM t_original_question WHERE question_id=?",
            (key,),
        ).fetchone()
    return OriginalQuestion(question_id=key, image=data, **row)


def query_recent() -> list[OriginalQuestion]:
    """按时间和主键倒序读取最近三张原图及其元数据。"""
    with database() as db:
        rows = db.execute("""SELECT question_id,create_time,image,status
            FROM t_original_question
            ORDER BY create_time DESC,question_id DESC LIMIT 3""")
        return [OriginalQuestion(**row) for row in rows]
