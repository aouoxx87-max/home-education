import json
import logging
import os
import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path

from fastapi import HTTPException

from .images import correct, save_figures
from .recognition import divide, recognize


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
            CREATE TABLE IF NOT EXISTS questions(
                paper TEXT REFERENCES papers(id), position INTEGER NOT NULL,
                content TEXT NOT NULL, confirmed INTEGER DEFAULT 0, version INTEGER DEFAULT 0,
                PRIMARY KEY(paper,position)
            );
        """)
        db.execute(
            "UPDATE papers SET stage='failed',error='识别中断，请重试' WHERE stage NOT IN ('ready','failed')"
        )


def owned(db, owner, paper_id):
    row = db.execute(
        "SELECT id,name,size,rotation,created,stage,boxes,error FROM papers WHERE id=? AND owner=?",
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
            "SELECT * FROM questions WHERE paper=? ORDER BY position", (paper_id,)
        )
        questions = [
            dict(
                **json.loads(q["content"]),
                position=q["position"],
                version=q["version"],
                confirmed=bool(q["confirmed"]),
            )
            for q in rows
        ]
        return {**paper, "boxes": json.loads(paper["boxes"]), "questions": questions}


def process(paper_id: str, rotation: int):
    folder = root() / paper_id
    try:
        page = correct(folder, rotation)
        with database() as db:
            db.execute("UPDATE papers SET stage='layout' WHERE id=?", (paper_id,))
        groups = divide(page)
        with database() as db:
            db.execute(
                "UPDATE papers SET stage='read',boxes=? WHERE id=?",
                (json.dumps([g.box for g in groups]), paper_id),
            )
        for i, group in enumerate(groups):
            question = recognize(page, group)
            save_figures(folder, question)
            with database() as db:
                db.execute(
                    "INSERT INTO questions(paper,position,content) VALUES(?,?,?)",
                    (paper_id, i, question.model_dump_json()),
                )
        with database() as db:
            db.execute("UPDATE papers SET stage='ready' WHERE id=?", (paper_id,))
    except Exception:
        logging.getLogger(__name__).exception("试卷识别失败 %s", paper_id)
        with database() as db:
            db.execute(
                "UPDATE papers SET stage='failed',error='未能完整识别，请检查照片方向和清晰度' WHERE id=?",
                (paper_id,),
            )
