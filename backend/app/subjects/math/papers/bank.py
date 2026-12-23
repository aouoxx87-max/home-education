"""SQLite identities and immutable snapshots. Caller owns the transaction."""

import io
import json
import math
import re
from decimal import Decimal
from uuid import uuid4

from fastapi import HTTPException
from PIL import Image

from .documents import document, needs_review

SCHEMA = """
CREATE TABLE IF NOT EXISTS bank_questions(
 id TEXT PRIMARY KEY, library TEXT NOT NULL, paper TEXT REFERENCES papers(id), position INTEGER,
 batch TEXT REFERENCES generation_batches(id), ordinal INTEGER CHECK(ordinal BETWEEN 1 AND 3),
 current_version TEXT REFERENCES question_versions(id), UNIQUE(library,paper,position), UNIQUE(batch,ordinal));
CREATE TABLE IF NOT EXISTS question_versions(
 id TEXT PRIMARY KEY, question_id TEXT NOT NULL REFERENCES bank_questions(id), revision INTEGER NOT NULL,
 confirmed INTEGER NOT NULL, editor TEXT NOT NULL, document TEXT NOT NULL, snapshot TEXT,
 UNIQUE(question_id,revision));
CREATE TABLE IF NOT EXISTS question_assets(
 id TEXT PRIMARY KEY, question_id TEXT NOT NULL REFERENCES bank_questions(id), role TEXT NOT NULL,
 mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, crop TEXT NOT NULL, file_data BLOB NOT NULL,
 UNIQUE(question_id,role,crop));
CREATE TABLE IF NOT EXISTS student_mistakes(
 seq INTEGER PRIMARY KEY, library TEXT NOT NULL, learner TEXT NOT NULL DEFAULT 'experience',
 question_id TEXT NOT NULL REFERENCES bank_questions(id), added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 corrected_at TEXT, mastery TEXT NOT NULL DEFAULT 'unknown', UNIQUE(library,learner,question_id));
CREATE INDEX IF NOT EXISTS mistakes_feed ON student_mistakes(library,learner,corrected_at,seq DESC);
CREATE TABLE IF NOT EXISTS question_attempts(
 library TEXT NOT NULL, learner TEXT NOT NULL DEFAULT 'experience', submission TEXT NOT NULL,
 version_id TEXT NOT NULL REFERENCES question_versions(id), scene TEXT NOT NULL, answers TEXT NOT NULL,
 result TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(library,learner,submission));
CREATE TABLE IF NOT EXISTS generation_batches(
 id TEXT PRIMARY KEY, library TEXT NOT NULL, version_id TEXT NOT NULL REFERENCES question_versions(id),
 request_id TEXT NOT NULL, model TEXT NOT NULL, status TEXT NOT NULL, error TEXT NOT NULL DEFAULT '',
 created TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(library,request_id));
CREATE TABLE IF NOT EXISTS generation_requests(library TEXT NOT NULL, request_id TEXT NOT NULL, batch_id TEXT NOT NULL REFERENCES generation_batches(id),PRIMARY KEY(library,request_id));
INSERT OR IGNORE INTO generation_requests SELECT library,request_id,id FROM generation_batches;
CREATE UNIQUE INDEX IF NOT EXISTS generation_active ON generation_batches(library,version_id) WHERE status IN ('running','ready');
"""


def pack(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def save_asset(db, page, qid, role, crop):
    key = pack(crop)
    existing = db.execute(
        "SELECT id FROM question_assets WHERE question_id=? AND role=? AND crop=?",
        (qid, role, key),
    ).fetchone()
    if existing:
        return existing[0]
    bounds = tuple(
        (math.floor if i < 2 else math.ceil)(Decimal(str(v)) * n)
        for i, (v, n) in enumerate(zip(crop, page.size * 2))
    )
    image = page.crop(bounds)
    data = io.BytesIO()
    image.save(data, "PNG")
    aid = uuid4().hex
    db.execute(
        "INSERT INTO question_assets VALUES(?,?,?,?,?,?,?,?)",
        (aid, qid, role, "image/png", *image.size, key, data.getvalue()),
    )
    return aid


def snapshot(db, folder, qid, revision, confirmed, editor, *, migrating=False):
    figures = {}
    shot = None
    if folder and (folder / "page.png").is_file():
        with Image.open(folder / "page.png") as page:
            shot = save_asset(db, page, qid, "question", editor["box"])
            figures = {
                i: save_asset(db, page, qid, "figure", b["box"])
                for i, b in enumerate(editor["blocks"])
                if b["kind"] == "figure"
            }
    elif folder and not migrating:
        raise HTTPException(409, "原页不可用，未保存裁剪")
    for i, asset_id in figures.items():
        editor["blocks"][i].update(file="", assetId=asset_id)
    doc, blanks = document(editor["blocks"], figures)
    answers = editor.get("answers", {})
    if answers and (
        set(answers) != set(blanks) or any(not s.strip() for s in answers.values())
    ):
        raise HTTPException(422, "答案须与每个填空一一对应")
    geo = editor.get("geometry")
    if geo and (
        len(blanks) != 1
        or answers
        and not equal(next(iter(answers.values())), str(geo["legA"] * geo["legB"]))
    ):
        raise HTTPException(422, "风筝总面积与填空或答案不一致")
    vid = uuid4().hex
    db.execute(
        "INSERT INTO question_versions VALUES(?,?,?,?,?,?,?)",
        (vid, qid, revision, confirmed, pack(editor), pack(doc), shot),
    )
    if confirmed:
        db.execute("UPDATE bank_questions SET current_version=? WHERE id=?", (vid, qid))
    return vid


def equal(a, b):
    from fractions import Fraction

    if not all(
        re.fullmatch(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:/[0-9]+)?", x.strip())
        for x in (a, b)
    ):
        return a.strip().casefold() == b.strip().casefold()
    try:
        return Fraction(a.strip()) == Fraction(b.strip())
    except (ValueError, ZeroDivisionError):
        return a.strip().casefold() == b.strip().casefold()


def new_source(
    db,
    root,
    owner,
    paper,
    position,
    editor,
    revision=0,
    confirmed=False,
    migrating=False,
):
    qid = uuid4().hex
    db.execute(
        "INSERT INTO bank_questions(id,library,paper,position) VALUES(?,?,?,?)",
        (qid, owner, paper, position),
    )
    snapshot(db, root / paper, qid, revision, confirmed, editor, migrating=migrating)


def migrate(db, root):
    db.executescript(SCHEMA)
    db.execute("BEGIN IMMEDIATE")
    if "mode" not in [r["name"] for r in db.execute("PRAGMA table_info(papers)")]:
        db.execute("ALTER TABLE papers ADD COLUMN mode TEXT NOT NULL DEFAULT 'page'")
    if db.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='questions'"
    ).fetchone():
        for r in db.execute(
            "SELECT q.*,p.owner FROM questions q JOIN papers p ON p.id=q.paper"
        ):
            new_source(
                db,
                root,
                r["owner"],
                r["paper"],
                r["position"],
                json.loads(r["content"]),
                r["version"],
                r["confirmed"],
                True,
            )
        db.execute("DROP TABLE questions")
    db.execute(
        "UPDATE generation_batches SET status='failed',error='interrupted' WHERE status='running'"
    )


LATEST = """FROM bank_questions q JOIN question_versions v ON v.question_id=q.id
 AND v.revision=(SELECT MAX(revision) FROM question_versions WHERE question_id=q.id)"""


def review_row(r):
    e = json.loads(r["editor"])
    return dict(
        **e,
        id=r["question_id"],
        versionId=r["id"],
        version=r["revision"],
        confirmed=bool(r["confirmed"]),
        position=r["position"],
        document=json.loads(r["document"]),
        needsReview=not r["confirmed"] and needs_review(e),
    )
