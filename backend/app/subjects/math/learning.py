import json
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import BaseModel, Field

from .papers import Owner
from .papers.bank import LATEST, equal, pack
from .papers.documents import needs_review
from .papers.storage import database, owned

router = APIRouter()
Id = Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")]


class Selection(BaseModel):
    id: Id
    versionId: Id


class Selections(BaseModel):
    questions: list[Selection] = Field(min_length=1, max_length=500)


@router.post("/papers/{paper_id}/mistakes")
def collect(owner: Owner, paper_id: str, body: Selections):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        paper = owned(db, owner, paper_id)
        if paper["stage"] not in ("ready", "failed"):
            raise HTTPException(409, "请等待识别完成")
        added = 0
        for item in body.questions:
            r = db.execute(
                "SELECT v.* " + LATEST + " WHERE q.paper=? AND q.library=? AND q.id=?",
                (paper_id, owner, item.id),
            ).fetchone()
            if not r:
                raise HTTPException(404, "题目不存在")
            if r["id"] != item.versionId:
                raise HTTPException(409, "题目已更新，请重新核对")
            e = json.loads(r["editor"])
            if not r["confirmed"] and (
                paper["stage"] == "failed"
                or needs_review(e)
                or e.get("answers")
                or e.get("geometry")
                or e.get("explanation")
            ):
                raise HTTPException(409, "请先确认校对内容")
            db.execute(
                "UPDATE bank_questions SET current_version=? WHERE id=?",
                (r["id"], item.id),
            )
            added += db.execute(
                "INSERT OR IGNORE INTO student_mistakes(library,question_id) VALUES(?,?)",
                (owner, item.id),
            ).rowcount
        return {"added": added, "existing": len(body.questions) - added}


PUBLIC = """SELECT v.*,q.position,q.paper,q.batch,m.added_at,m.corrected_at,m.mastery,m.seq FROM bank_questions q
 JOIN question_versions v ON v.id=q.current_version
 LEFT JOIN student_mistakes m ON m.question_id=q.id AND m.library=q.library AND m.learner='experience'
 WHERE q.library=? AND (m.seq IS NOT NULL OR q.batch IS NOT NULL)"""


def current(db, owner, qid, version=None):
    r = db.execute(PUBLIC + " AND q.id=?", (owner, qid)).fetchone()
    if not r:
        raise HTTPException(404, "没有找到题目")
    if version and r["id"] != version:
        raise HTTPException(409, "题目版本已更新，请重新打开")
    return r


def public(r):
    e = json.loads(r["editor"])
    doc = json.loads(r["document"])
    trusted = bool(r["confirmed"])
    return {
        "id": r["question_id"],
        "versionId": r["id"],
        "document": doc,
        "number": e["number"],
        "category": e["category"],
        "topic": e.get("topic") or "未分类",
        "snapshot": r["snapshot"],
        "geometry": e.get("geometry") if trusted else None,
        "canCheck": bool(trusted and e.get("answers")),
        "corrected": bool(r["corrected_at"]),
        "addedAt": r["added_at"],
        "mastery": r["mastery"],
        "scene": "similar" if r["batch"] else "original",
    }


@router.get("/mistakes")
def feed(
    owner: Owner,
    status: Literal["all", "pending", "corrected"] = "all",
    topic: str = "",
    cursor: int | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 48,
):
    query = PUBLIC + " AND m.seq IS NOT NULL"
    args = [owner]
    if status != "all":
        query += " AND m.corrected_at IS " + (
            "NULL" if status == "pending" else "NOT NULL"
        )
    if topic:
        query += " AND COALESCE(NULLIF(json_extract(v.editor,'$.topic'),''),'未分类')=?"
        args.append(topic)
    with database() as db:
        db.execute("BEGIN")
        total = db.execute("SELECT COUNT(*) FROM (" + query + ")", args).fetchone()[0]
        if cursor is not None:
            query += " AND m.seq<?"
            args.append(cursor)
        rows = db.execute(
            query + " ORDER BY m.seq DESC LIMIT ?", (*args, limit + 1)
        ).fetchall()
        topics = [
            r[0]
            for r in db.execute(
                "SELECT DISTINCT COALESCE(NULLIF(json_extract(editor,'$.topic'),''),'未分类') FROM ("
                + PUBLIC
                + " AND m.seq IS NOT NULL) ORDER BY 1",
                (owner,),
            )
        ]
        return {
            "items": [public(r) for r in rows[:limit]],
            "total": total,
            "next": rows[limit - 1]["seq"] if len(rows) > limit else None,
            "topics": topics,
        }


@router.get("/questions/{qid}")
def question(owner: Owner, qid: Id):
    with database() as db:
        return public(current(db, owner, qid))


@router.get("/assets/{aid}")
def asset(owner: Owner, aid: Id):
    with database() as db:
        r = db.execute(
            "SELECT a.mime,a.file_data FROM question_assets a JOIN bank_questions q ON q.id=a.question_id WHERE a.id=? AND q.library=?",
            (aid, owner),
        ).fetchone()
        if not r:
            raise HTTPException(404, "题图不存在")
        return Response(
            bytes(r[1]),
            media_type=r[0],
            headers={
                "Cache-Control": "private,no-store",
                "X-Content-Type-Options": "nosniff",
            },
        )


class Attempt(BaseModel):
    versionId: Id
    submissionId: str = Field(min_length=1, max_length=80)
    answers: dict[str, Annotated[str, Field(max_length=180)]] = Field(
        min_length=1, max_length=100
    )


@router.post("/questions/{qid}/attempts")
def attempt(owner: Owner, qid: Id, body: Attempt):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        r = current(db, owner, qid)
        e = json.loads(r["editor"])
        key = (owner, body.submissionId)
        prior = db.execute(
            "SELECT * FROM question_attempts WHERE library=? AND submission=?", key
        ).fetchone()
        if prior:
            if (
                r["id"] != body.versionId
                or prior["version_id"] != body.versionId
                or json.loads(prior["answers"]) != body.answers
            ):
                raise HTTPException(409, "提交标识已用于其他作答")
            return json.loads(prior["result"])
        if r["id"] != body.versionId:
            raise HTTPException(409, "题目版本已更新")
        expected = e.get("answers", {}) if r["confirmed"] else {}
        if expected and set(expected) != set(body.answers):
            raise HTTPException(422, "请填写所有空位")
        verdict = (
            (
                "correct"
                if all(equal(body.answers[k], v) for k, v in expected.items())
                else "incorrect"
            )
            if expected
            else "ungraded"
        )
        scene = "similar" if r["batch"] else "original"
        corrected = bool(r["corrected_at"])
        if verdict == "correct" and scene == "original" and not corrected:
            db.execute(
                "UPDATE student_mistakes SET corrected_at=CURRENT_TIMESTAMP WHERE library=? AND question_id=?",
                (owner, qid),
            )
            corrected = True
        result = {"verdict": verdict, "corrected": corrected}
        db.execute(
            "INSERT INTO question_attempts(library,submission,version_id,scene,answers,result) VALUES(?,?,?,?,?,?)",
            (*key, body.versionId, scene, pack(body.answers), pack(result)),
        )
        return result


@router.get("/questions/{qid}/explanation")
def explanation(owner: Owner, qid: Id, versionId: Id):
    with database() as db:
        r = current(db, owner, qid, versionId)
        return {
            "text": (
                json.loads(r["editor"]).get("explanation") if r["confirmed"] else None
            )
            or "暂无已核对的讲解，请对照原题自主复习。"
        }


@router.get("/questions/{qid}/last-attempt")
def last_attempt(owner: Owner, qid: Id, versionId: Id):
    with database() as db:
        current(db, owner, qid, versionId)
        r = db.execute(
            "SELECT answers,result FROM question_attempts WHERE library=? AND learner='experience' AND version_id=? ORDER BY rowid DESC LIMIT 1",
            (owner, versionId),
        ).fetchone()
        return (
            {"answers": json.loads(r["answers"]), **json.loads(r["result"])}
            if r
            else None
        )
