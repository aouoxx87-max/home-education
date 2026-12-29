import fcntl
import os
import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path
from typing import Literal

from app.multi_module import multi_dao
from app.question_module import question_service

from .upload_model import OriginalQuestion, UploadType


def root() -> Path:
    """定位私有原图目录。"""
    return Path(os.getenv("XINGYA_VISION_DIR", Path.home() / ".xingya" / "ark-vision"))


@contextmanager
def database():
    """为一次读写提供独立连接并提交或回滚。"""
    with closing(sqlite3.connect(root() / "vision.sqlite3", timeout=10)) as db, db:
        db.row_factory = sqlite3.Row
        yield db


@contextmanager
def exclusive_storage():
    """在服务期独占目录，防止另一进程启动时复位进行中的任务。"""
    root().mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(root(), os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        initialize()
        yield
    finally:
        os.close(fd)


def initialize() -> None:
    """在同一事务初始化原图表和题目表，保留既有启动恢复规则。"""
    root().mkdir(mode=0o700, parents=True, exist_ok=True)
    if (root() / "papers.sqlite3").exists():
        raise RuntimeError("请使用独立目录，禁止访问或迁移旧试卷库")
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""CREATE TABLE IF NOT EXISTS t_original_question(
            question_id INTEGER PRIMARY KEY AUTOINCREMENT, image BLOB NOT NULL,
            create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            status BIGINT DEFAULT 0, type TEXT NOT NULL DEFAULT 'single')""")
        ensure_columns(db)
        db.execute("""CREATE INDEX IF NOT EXISTS original_recent
            ON t_original_question(create_time DESC, question_id DESC)""")
        check_index(db)
        question_service.initialize(db)
        multi_dao.initialize(db)
        db.execute("UPDATE t_original_question SET status=0 WHERE status=1")


def ensure_columns(db: sqlite3.Connection) -> None:
    """仅为已知旧表追加缺失的状态和类型列，历史原图默认为错题截图。"""
    columns = [
        tuple(row[1:]) for row in db.execute("PRAGMA table_xinfo(t_original_question)")
    ]
    legacy = [
        ("question_id", "INTEGER", 0, None, 1, 0),
        ("image", "BLOB", 1, None, 0, 0),
        ("create_time", "TEXT", 1, "CURRENT_TIMESTAMP", 0, 0),
    ]
    with_status = [*legacy, ("status", "BIGINT", 0, "0", 0, 0)]
    if columns == legacy:
        db.execute("ALTER TABLE t_original_question ADD COLUMN status BIGINT DEFAULT 0")
    if columns in (legacy, with_status):
        db.execute("ALTER TABLE t_original_question ADD COLUMN type TEXT NOT NULL DEFAULT 'single'")
    elif columns != [*with_status, ("type", "TEXT", 1, "'single'", 0, 0)]:
        raise RuntimeError("原图表结构不兼容，请检查已有数据库")


def check_index(db: sqlite3.Connection) -> None:
    """核对最近上传索引的排序及唯一性。"""
    index = db.execute("""SELECT "unique",partial FROM pragma_index_list('t_original_question')
                          WHERE name='original_recent'""").fetchone()
    keys = [
        row[2:4] for row in db.execute("PRAGMA index_xinfo(original_recent)") if row[5]
    ]
    if not index or any(index) or keys != [("create_time", 1), ("question_id", 1)]:
        raise RuntimeError("原图索引不兼容，请检查已有数据库")


def save_original(data: bytes, kind: UploadType) -> OriginalQuestion:
    """保存一张完整原图和分类，读取数据库生成的时间和默认状态。"""
    with database() as db:
        key = db.execute(
            "INSERT INTO t_original_question(image,type) VALUES (?,?)", (data, kind)
        ).lastrowid
        row = db.execute(
            "SELECT create_time,status FROM t_original_question WHERE question_id=?",
            (key,),
        ).fetchone()
    return OriginalQuestion(question_id=key, image=data, type=kind, **row)


PUBLIC = "NOT EXISTS (SELECT 1 FROM t_multi_crop WHERE origin_id=question_id)"
RECENT = f"FROM t_original_question WHERE {PUBLIC} ORDER BY create_time DESC,question_id DESC LIMIT 6"


def query_recent() -> list[OriginalQuestion]:
    """按时间和主键倒序读取最近六张原图及其元数据。"""
    with database() as db:
        rows = db.execute("SELECT question_id,create_time,image,status,type " + RECENT)
        return [OriginalQuestion(**row) for row in rows]


def query_statuses() -> list[tuple[int, int | None, UploadType]]:
    """按相同顺序只读取编号、状态和类型，不提取图片。"""
    with database() as db:
        rows = db.execute("SELECT question_id,status,type " + RECENT)
        return [(key, status, kind) for key, status, kind in rows]


def claim(question_id: int) -> bytes | int | Literal["multi"] | None:
    """只认领错题截图，未认领时区分多题、已有状态和缺失。"""
    with database() as db:
        row = db.execute(
            f"""UPDATE t_original_question SET status=1
               WHERE question_id=? AND type='single' AND {PUBLIC}
                 AND (status=0 OR status IS NULL) RETURNING image""",
            (question_id,),
        ).fetchone()
        if row:
            return row["image"]
        current = db.execute(
            f"SELECT status,type FROM t_original_question WHERE question_id=? AND {PUBLIC}",
            (question_id,),
        ).fetchone()
        if current and current["type"] != "single":
            return "multi"
        return current["status"] if current else None


def finish(db: sqlite3.Connection, question_id: int, status: int) -> bool:
    """在调用方事务中仅更新仍在识别的原图，删除后不补写。"""
    result = db.execute(
        "UPDATE t_original_question SET status=? WHERE question_id=? AND status=1",
        (status, question_id),
    )
    return result.rowcount == 1


def delete_original(question_id: int) -> bool:
    """仅允许删除用户上传的原图，同时取消未完成的分题。"""
    with database() as db:
        row = db.execute(
            f"DELETE FROM t_original_question WHERE question_id=? AND {PUBLIC} RETURNING type",
            (question_id,),
        ).fetchone()
        if row and row["type"] == "multi":
            multi_dao.remove_parent(db, question_id)
        return row is not None


def is_identifying(question_id: int) -> bool:
    """在识别和自动配图真正外发前只查原编号是否仍在识别中，不再读取图片。"""
    with database() as db:
        row = db.execute(
            "SELECT 1 FROM t_original_question WHERE question_id=? AND status=1",
            (question_id,),
        ).fetchone()
        return row is not None
