import json
import sqlite3

from .multi_model import Crop


def initialize(db: sqlite3.Connection) -> None:
    """在原图库的启动事务建表，独占目录后把中断的分题留给用户手动重试。"""
    db.execute("""CREATE TABLE IF NOT EXISTS t_multi_split(
        parent_id INTEGER PRIMARY KEY, version INTEGER NOT NULL,
        phase TEXT NOT NULL, result TEXT, width INTEGER, height INTEGER)""")
    db.execute("""CREATE TABLE IF NOT EXISTS t_multi_crop(
        parent_id INTEGER NOT NULL, position INTEGER NOT NULL,
        origin_id INTEGER NOT NULL UNIQUE, regions TEXT NOT NULL, attempt INTEGER NOT NULL,
        PRIMARY KEY(parent_id,position))""")
    db.execute("UPDATE t_multi_split SET phase='failed' WHERE phase='processing'")


def image(db: sqlite3.Connection, parent: int) -> bytes | None:
    """只取指定多题原图。"""
    row = db.execute(
        "SELECT image FROM t_original_question WHERE question_id=? AND type='multi'",
        (parent,),
    ).fetchone()
    return row["image"] if row else None


def snapshot(db: sqlite3.Connection, parent: int) -> sqlite3.Row | None:
    """区分原图不存在与尚未分题，不加载图片。"""
    return db.execute(
        """SELECT coalesce(s.phase,'idle') phase, coalesce(s.version,0) version, s.result, s.width, s.height
           FROM t_original_question o LEFT JOIN t_multi_split s ON s.parent_id=o.question_id
           WHERE o.question_id=? AND o.type='multi'""", (parent,)
    ).fetchone()


def crops(db: sqlite3.Connection, parent: int) -> list[sqlite3.Row]:
    """按阅读位置关联裁图、提交次数和单题状态。"""
    return db.execute(
        """SELECT position,origin_id,regions,attempt,status FROM t_multi_crop
           JOIN t_original_question ON question_id=origin_id WHERE parent_id=?""",
        (parent,),
    ).fetchall()


def claim_split(db: sqlite3.Connection, parent: int, version: int) -> bool:
    """仅首次进入或明确重试当前失败版本时递增版本。"""
    if not version:
        return db.execute(
            "INSERT OR IGNORE INTO t_multi_split(parent_id,version,phase) VALUES (?,1,'processing')",
            (parent,),
        ).rowcount == 1
    return db.execute(
        """UPDATE t_multi_split SET phase='processing',version=version+1
           WHERE parent_id=? AND version=? AND phase='failed'""", (parent, version)
    ).rowcount == 1


def finish_split(db: sqlite3.Connection, parent: int, version: int,
                 result: str | None, size: tuple[int, int]) -> bool:
    """仅结算本次仍存在的认领，不重新插入已删除的数据。"""
    return db.execute(
        """UPDATE t_multi_split SET phase=?,result=?,width=?,height=?
           WHERE parent_id=? AND version=? AND phase='processing'""",
        ("ready" if result else "failed", result, *size, parent, version),
    ).rowcount == 1


def set_visibility(db: sqlite3.Connection, parent: int, position: int, state: dict) -> None:
    """仅写当前题的移除记录，保留原分题数组和未编辑的模型结果。"""
    db.execute(
        "UPDATE t_multi_split SET result=json_set(result,?,json(?)) WHERE parent_id=?",
        (f"$.questions[{position}].visibility", json.dumps(state), parent),
    )


def claim_crop(db: sqlite3.Connection, parent: int, item: Crop, data: bytes) -> int | None:
    """在写锁内按父图和顺序创建唯一单题原图，失败重试时沿用子图编号。"""
    previous = db.execute(
        """SELECT origin_id,attempt,status FROM t_multi_crop
           JOIN t_original_question ON question_id=origin_id
           WHERE parent_id=? AND position=?""", (parent, item.position)
    ).fetchone()
    regions = json.dumps([region.model_dump() for region in item.regions])
    if previous:
        if previous["attempt"] != item.attempt or previous["status"] != 0:
            return None
        key = previous["origin_id"]
        db.execute(
            "UPDATE t_original_question SET image=?,status=1 WHERE question_id=?",
            (data, key),
        )
        db.execute(
            "UPDATE t_multi_crop SET regions=?,attempt=attempt+1 WHERE origin_id=?",
            (regions, key),
        )
        return key
    if item.attempt:
        return None
    key = db.execute(
        "INSERT INTO t_original_question(image,type,status) VALUES (?,'single',1)", (data,)
    ).lastrowid
    db.execute(
        "INSERT INTO t_multi_crop(parent_id,position,origin_id,regions,attempt) VALUES (?,?,?,?,1)",
        (parent, item.position, key, regions),
    )
    return key


def remove_parent(db: sqlite3.Connection, parent: int) -> None:
    """删除分题缓存和未入库裁图，保留已入库题目的独立原图和追溯关系。"""
    db.execute("DELETE FROM t_multi_split WHERE parent_id=?", (parent,))
    db.execute(
        """DELETE FROM t_original_question WHERE status!=2 AND question_id IN
           (SELECT origin_id FROM t_multi_crop WHERE parent_id=?)""", (parent,)
    )
    db.execute(
        """DELETE FROM t_multi_crop WHERE parent_id=? AND NOT EXISTS
           (SELECT 1 FROM t_original_question WHERE question_id=origin_id)""", (parent,)
    )
