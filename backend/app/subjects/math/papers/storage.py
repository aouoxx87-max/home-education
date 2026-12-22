import json
import logging
import os
import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path

from fastapi import HTTPException

from . import bank
from .images import correct, save_figures
from .recognition import Group, divide, recognize


def root() -> Path:
    return Path(os.getenv("XINGYA_PAPER_DIR", Path.home() / ".xingya" / "papers"))


@contextmanager
def database():
    with closing(sqlite3.connect(root() / "papers.sqlite3", timeout=10)) as db, db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        yield db


def initialize():
    root().mkdir(mode=0o700, parents=True, exist_ok=True)
    with database() as db:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS papers(
                id TEXT PRIMARY KEY, owner TEXT NOT NULL, digest TEXT NOT NULL,
                name TEXT NOT NULL, size INTEGER NOT NULL, rotation INTEGER NOT NULL,
                created TEXT DEFAULT CURRENT_TIMESTAMP, stage TEXT DEFAULT 'correct',
                boxes TEXT DEFAULT '[]', error TEXT DEFAULT '',
                UNIQUE(owner,digest,rotation)
            );
        """)
        bank.migrate(db, root())
        db.execute(
            "UPDATE papers SET stage='failed',error='识别中断，请重试' WHERE stage NOT IN ('ready','failed')"
        )


def owned(db, owner, paper_id):
    row = db.execute(
        "SELECT id,name,size,rotation,created,stage,boxes,error,mode FROM papers WHERE id=? AND owner=?",
        (paper_id, owner),
    ).fetchone()
    if row is None:
        raise HTTPException(404, "没有找到试卷")
    return row


def detail(owner, paper_id):
    with database() as db:
        db.execute("BEGIN")
        paper = owned(db, owner, paper_id)
        rows = db.execute(
            "SELECT q.position,v.* "
            + bank.LATEST
            + " WHERE q.paper=? AND q.library=? ORDER BY position",
            (paper_id, owner),
        )
        questions = [bank.review_row(q) for q in rows]
        return {**paper, "boxes": json.loads(paper["boxes"]), "questions": questions}


def process(paper_id: str, rotation: int):
    folder = root() / paper_id
    try:
        page = correct(folder, rotation)
        with database() as db:
            db.execute("UPDATE papers SET stage='layout' WHERE id=?", (paper_id,))
            owner, mode = db.execute(
                "SELECT owner,mode FROM papers WHERE id=?", (paper_id,)
            ).fetchone()
        groups = divide(page)
        if mode == "single" and len(groups) > 1:
            boxes = list(zip(*(g.box for g in groups)))
            groups = [
                Group(
                    groups[0].number,
                    (min(boxes[0]), min(boxes[1]), max(boxes[2]), max(boxes[3])),
                    [part for g in groups for part in g.parts],
                )
            ]
        with database() as db:
            db.execute(
                "UPDATE papers SET stage='read',boxes=? WHERE id=?",
                (json.dumps([g.box for g in groups]), paper_id),
            )
        with database() as db:
            existing = {
                r[0]
                for r in db.execute(
                    "SELECT position FROM bank_questions WHERE paper=?", (paper_id,)
                )
            }
        for i, group in enumerate(groups):
            if i in existing:
                continue
            question = recognize(page, group)
            save_figures(folder, question)
            with database() as db:
                bank.new_source(db, root(), owner, paper_id, i, question.model_dump())
        with database() as db:
            db.execute("UPDATE papers SET stage='ready' WHERE id=?", (paper_id,))
    except Exception:
        logging.getLogger(__name__).exception("试卷识别失败 %s", paper_id)
        with database() as db:
            db.execute(
                "UPDATE papers SET stage='failed',error='未能完整识别，请检查照片方向和清晰度' WHERE id=?",
                (paper_id,),
            )
