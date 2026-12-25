import json
import logging
import os
import sqlite3
import time
from contextlib import closing, contextmanager
from pathlib import Path

from fastapi import HTTPException
from PIL import Image

from . import bank, vision


def root() -> Path:
    return Path(os.getenv("XINGYA_VISION_DIR", Path.home() / ".xingya" / "ark-vision"))


@contextmanager
def database():
    with closing(sqlite3.connect(root() / "vision.sqlite3", timeout=10)) as db, db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        yield db


def initialize():
    root().mkdir(mode=0o700, parents=True, exist_ok=True)
    if (root() / "papers.sqlite3").exists():
        raise RuntimeError("方舟预览须使用独立目录，禁止访问或迁移旧试卷库")
    with database() as db:
        db.executescript("""CREATE TABLE IF NOT EXISTS papers(
            id TEXT PRIMARY KEY, owner TEXT NOT NULL,digest TEXT NOT NULL,name TEXT NOT NULL,size INTEGER NOT NULL,
            rotation INTEGER NOT NULL, mode TEXT DEFAULT 'page',created TEXT DEFAULT CURRENT_TIMESTAMP,
            stage TEXT DEFAULT 'read',error TEXT DEFAULT '',request_id TEXT,attempt INTEGER NOT NULL DEFAULT 1,
            width INTEGER, height INTEGER,orientation INTEGER,source TEXT DEFAULT 'ark',prompt_version TEXT,
            warnings TEXT DEFAULT '[]',retry_after REAL DEFAULT 0,elapsed REAL DEFAULT 0,error_code TEXT DEFAULT '',
            UNIQUE(owner,request_id));
            CREATE TABLE IF NOT EXISTS alternatives(paper TEXT REFERENCES papers(id),attempt INTEGER,
            ordinal INTEGER, question_id TEXT, editor TEXT,PRIMARY KEY(paper,attempt,ordinal));""")
        db.executescript(bank.SCHEMA)
        db.execute("""CREATE TABLE IF NOT EXISTS t_original_question(
            question_id INTEGER PRIMARY KEY AUTOINCREMENT, image BLOB NOT NULL,
            create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)""")
        db.execute("""CREATE INDEX IF NOT EXISTS original_recent
            ON t_original_question(create_time DESC, question_id DESC)""")
        db.execute(
            "UPDATE papers SET stage='failed',error_code='interrupted',error='识别中断，不会自动重传，请核对后重试' WHERE stage NOT IN ('ready','failed')"
        )
        db.execute(
            "UPDATE generation_batches SET status='failed',error='interrupted' WHERE status='running'"
        )


def owned(db, owner, paper_id):
    row = db.execute(
        "SELECT id,name,size,rotation,created,stage,error,mode,width,height,orientation,source,prompt_version,attempt,warnings,retry_after,elapsed,error_code FROM papers WHERE id=? AND owner=?",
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
        alternatives = [
            {
                "attempt": r[0],
                "ordinal": r[1],
                "questionId": r[2],
                "editor": bank.display_editor(r[3]),
            }
            for r in db.execute(
                "SELECT attempt,ordinal,question_id,editor FROM alternatives WHERE paper=? ORDER BY attempt,ordinal",
                (paper_id,),
            )
        ]
        return {
            **paper,
            "warnings": json.loads(paper["warnings"]),
            "boxes": [q["box"] for q in questions],
            "questions": questions,
            "alternatives": alternatives,
        }


def save_candidates(owner, paper_id, attempt, questions, warnings, page):
    with database() as db:
        prior = [
            {
                "id": r[0],
                "version": r[1],
                "box": json.loads(r[2])["box"],
                "protected": r[3] is not None
                or json.loads(r[2]).get("source") == "manual",
            }
            for r in db.execute(
                "SELECT q.id,v.revision,v.editor,q.current_version "
                + bank.LATEST
                + " WHERE q.paper=?",
                (paper_id,),
            )
        ]
    folder = root() / paper_id
    for i, e in enumerate(questions):
        e["attempt"] = attempt
        try:
            encoded = bank.encode_assets(page, e)
            with database() as db:
                if not prior:
                    bank.new_source(db, root(), owner, paper_id, i, e, encoded=encoded)
                else:
                    matches = [
                        p for p in prior if vision.overlap(p["box"], e["box"]) >= 0.8
                    ]
                    match = matches[0] if len(matches) == 1 else None
                    if (
                        match
                        and not match["protected"]
                        and sum(
                            vision.overlap(match["box"], q["box"]) >= 0.8
                            for q in questions
                        )
                        == 1
                    ):
                        bank.snapshot(
                            db,
                            folder,
                            match["id"],
                            match["version"] + 1,
                            False,
                            e,
                            encoded=encoded,
                        )
                    else:
                        db.execute(
                            "INSERT INTO alternatives VALUES(?,?,?,?,?)",
                            (
                                paper_id,
                                attempt,
                                i,
                                match["id"] if match else None,
                                bank.pack(e),
                            ),
                        )
        except ValueError:
            warnings.append(f"第 {i + 1} 个候选排版无效，请在原图补题")
    with database() as db:
        if not db.execute(
            "SELECT 1 FROM bank_questions WHERE paper=?", (paper_id,)
        ).fetchone():
            raise vision.Fault("layout", "方舟没有可保存的有效题目，请核对原图")


def process(paper_id):
    started = time.monotonic()
    stage, code, error, warnings, wait = "ready", "", "", [], 0
    try:
        with database() as db:
            owner, mode, attempt = db.execute(
                "SELECT owner,mode,attempt FROM papers WHERE id=?", (paper_id,)
            ).fetchone()
        with Image.open(root() / paper_id / "page.png") as page:
            questions, warnings = vision.transcribe(page, mode)
            save_candidates(owner, paper_id, attempt, questions, warnings, page)
    except vision.Fault as e:
        stage, code, error, wait = "failed", e.code, e.message, e.wait
    except Exception:  # noqa: BLE001 — 后台任务须结算状态，但不可记录可能含卷面的异常详情。
        stage, code, error = "failed", "internal", "识别或保存中断，原图已保留"
    elapsed = round(time.monotonic() - started, 3)
    with database() as db:
        db.execute(
            "UPDATE papers SET stage=?,error_code=?,error=?,warnings=?,elapsed=?,retry_after=? WHERE id=?",
            (
                stage,
                code,
                error,
                bank.pack(warnings),
                elapsed,
                time.time() + wait if wait else 0,
                paper_id,
            ),
        )
    logging.getLogger(__name__).info(
        "vision task=%s version=%s seconds=%.3f result=%s attempt=%d",
        paper_id,
        vision.VERSION,
        elapsed,
        code or "ok",
        attempt,
    )
