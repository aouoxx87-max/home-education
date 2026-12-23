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


def encode_assets(page, editor):
    # 每次只在内存保留一道题的裁片；压缩发生在写事务之前。
    regions = [(-1, "question", editor["box"])] + [
        (i, "figure", b["box"])
        for i, b in enumerate(editor["blocks"])
        if b["kind"] == "figure"
    ]
    encoded = []
    for index, role, crop in regions:
        bounds = tuple(
            (math.floor if i < 2 else math.ceil)(Decimal(str(v)) * n)
            for i, (v, n) in enumerate(zip(crop, page.size * 2))
        )
        im = page.crop(bounds)
        buf = io.BytesIO()
        im.save(buf, "PNG")
        encoded.append((index, role, pack(crop), im.size, buf.getvalue()))
    return encoded


def save_asset(db, qid, role, key, size, data):
    existing = db.execute(
        "SELECT id FROM question_assets WHERE question_id=? AND role=? AND crop=?",
        (qid, role, key),
    ).fetchone()
    if existing:
        return existing[0]
    aid = uuid4().hex
    db.execute(
        "INSERT INTO question_assets VALUES(?,?,?,?,?,?,?,?)",
        (aid, qid, role, "image/png", *size, key, data),
    )
    return aid


def snapshot(db, folder, qid, revision, confirmed, editor, *, encoded=None):
    figures, shot = {}, None
    if encoded is None and folder:
        if not (folder / "page.png").is_file():
            raise HTTPException(409, "原页不可用，未保存裁剪")
        with Image.open(folder / "page.png") as page:
            encoded = encode_assets(page, editor)
    for index, role, key, size, data in encoded or ():
        aid = save_asset(db, qid, role, key, size, data)
        if role == "figure":
            figures[index] = aid
        else:
            shot = aid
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
    encoded=None,
):
    qid = uuid4().hex
    db.execute(
        "INSERT INTO bank_questions(id,library,paper,position) VALUES(?,?,?,?)",
        (qid, owner, paper, position),
    )
    snapshot(db, root / paper, qid, revision, confirmed, editor, encoded=encoded)


LATEST = """FROM bank_questions q JOIN question_versions v ON v.question_id=q.id
 AND v.revision=(SELECT MAX(revision) FROM question_versions WHERE question_id=q.id)"""


# 句点也可能是小数点。裸数字式标签仅接受印刷分隔、同号和明确题干开头同时出现。
_MAIN_LABEL = re.compile(
    r"^(?:第[ \t　]*(?P<explicit>[0-9]+)[ \t　]*题[：:][ \t　]*"
    r"|(?P<ordinal>[0-9]+)(?:[.．][ \t　]+|、[ \t　]*)(?=如图[所，,:：]|观察(?:下|图)|选择(?:正确|合适)|计算[：:]|求出|请(?:求|填|写|选)))"
)


def display_version(row):
    doc = json.loads(row["document"])
    return display_editor(row["editor"], doc), doc


def display_editor(serialized, doc=None):
    """只投影本次读取的模型版本；不写回 editor，也不重建带空位 ID 的 document。"""
    editor = json.loads(serialized)
    blocks = editor["blocks"]
    if (
        editor.get("source") != "ark"
        or not blocks
        or blocks[0]["kind"] != "text"
        or blocks[0].get("uncertain")
    ):
        return editor
    text = blocks[0]["text"]
    marker = _MAIN_LABEL.match(text)
    if (
        not marker
        or (marker["explicit"] or marker["ordinal"]) != editor["number"]
        or not text[marker.end() :].strip()
    ):
        return editor
    if doc is not None:
        first = next(iter(doc["blocks"]), None)
        nodes = first["nodes"] if first and first["kind"] == "paragraph" else []
        if not (
            nodes
            and nodes[0]["kind"] == "text"
            and nodes[0]["value"].startswith(marker[0])
            and text.startswith(nodes[0]["value"])
        ):
            return editor
        nodes[0]["value"] = nodes[0]["value"][marker.end() :]
    blocks[0]["text"] = text[marker.end() :]
    return editor


def review_row(r):
    e, doc = display_version(r)
    return dict(
        **e,
        id=r["question_id"],
        versionId=r["id"],
        version=r["revision"],
        confirmed=bool(r["confirmed"]),
        position=r["position"],
        document=doc,
        needsReview=not r["confirmed"] and needs_review(e),
    )
