import hashlib
import json
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import (
    APIRouter,
    Cookie,
    Depends,
    Form,
    HTTPException,
    Path,
    Query,
    Request,
    Response,
    UploadFile,
)
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app.session.router import LIBRARY_COOKIE, SESSION_COOKIE
from app.session.service import sessions

from . import bank, vision
from .documents import needs_review
from .models import Revision
from .storage import database, detail, initialize, owned, process, root


@asynccontextmanager
async def lifespan(app):
    initialize()
    with ThreadPoolExecutor(max_workers=2) as pool:
        app.state.paper_pool = pool
        yield


router = APIRouter(prefix="/papers", lifespan=lifespan)


def library(
    response: Response,
    session: str = Cookie("", alias=SESSION_COOKIE),
    paper_library: str = Cookie("", alias=LIBRARY_COOKIE),
) -> str:
    response.headers["Cache-Control"] = "no-store"
    owner = hashlib.sha256(paper_library.encode()).hexdigest()
    if not paper_library or sessions.get(session, (0, ""))[1] != owner:
        raise HTTPException(401, "试卷库凭证已变更，请重新登录")
    return owner


Owner = Annotated[str, Depends(library)]
PaperId = Annotated[str, Path(pattern="^[0-9a-f]{32}$")]


@router.get("")
def recent(owner: Owner):
    with database() as db:
        rows = db.execute(
            """SELECT p.id,p.name,p.stage,p.created,COUNT(q.position) AS total,
            COUNT(q.position) FILTER (WHERE v.confirmed=0) AS pending FROM papers p
            LEFT JOIN bank_questions q ON p.id=q.paper LEFT JOIN question_versions v ON v.question_id=q.id
            AND v.revision=(SELECT MAX(revision) FROM question_versions WHERE question_id=q.id)
            WHERE p.owner=? GROUP BY p.id ORDER BY p.rowid DESC""",
            (owner,),
        )
        return [dict(r) for r in rows]


@router.post("", status_code=202)
def upload(
    request: Request,
    owner: Owner,
    file: UploadFile,
    consent: Annotated[Literal["send-to-ark"], Form()],
    requestId: Annotated[str, Form(pattern=r"^[a-zA-Z0-9-]{8,80}$")],
    mode: Literal["single", "page"] = "page",
    rotation: Annotated[int, Query(ge=0, le=270, multiple_of=90)] = 0,
):
    data = file.file.read(16 * 1024 * 1024 + 1)
    if len(data) > 16 * 1024 * 1024:
        raise HTTPException(413, "图片不能超过 16 MB")
    digest = hashlib.sha256(data).hexdigest()
    page, orientation = vision.prepare(data, rotation)
    paper_id = uuid4().hex
    # 原图写入不占用数据库写锁；同请求竞争者仅保留赢家的文件。
    folder = root() / paper_id
    folder.mkdir(mode=0o700)
    path = folder / "page.png"
    stored = False
    try:
        page.save(path, "PNG")
        with database() as db:
            db.execute("BEGIN IMMEDIATE")
            existing = db.execute(
                "SELECT id,digest,rotation,mode FROM papers WHERE owner=? AND request_id=?",
                (owner, requestId),
            ).fetchone()
            if existing:
                if tuple(existing)[1:] != (digest, rotation, mode):
                    raise HTTPException(409, "请求标识已用于其他图片或方向")
                return {"id": existing["id"]}
            db.execute(
                "INSERT INTO papers(id,owner,digest,name,size,rotation,mode,request_id,width,height,orientation,prompt_version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    paper_id,
                    owner,
                    digest,
                    (file.filename or "试卷")[:200],
                    len(data),
                    rotation,
                    mode,
                    requestId,
                    *page.size,
                    orientation,
                    vision.VERSION,
                ),
            )
        stored = True
    finally:
        if not stored:
            path.unlink(missing_ok=True)
            folder.rmdir()
    request.app.state.paper_pool.submit(process, paper_id)
    return {"id": paper_id}


@router.get("/{paper_id}")
def get_paper(owner: Owner, paper_id: PaperId):
    return detail(owner, paper_id)


class Retry(BaseModel):
    consent: Literal["send-to-ark"]
    attempt: int = Field(ge=1)


@router.post("/{paper_id}/retry", status_code=202)
def retry(request: Request, owner: Owner, paper_id: PaperId, body: Retry):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        paper = owned(db, owner, paper_id)
        remaining = paper["retry_after"] - time.time()
        if remaining > 0:
            raise HTTPException(
                429,
                "请在限流等待结束后重试",
                headers={"Retry-After": str(int(remaining) + 1)},
            )
        if body.attempt != paper["attempt"] or paper["stage"] not in (
            "ready",
            "failed",
        ):
            raise HTTPException(409, "本次尝试已经发起，请刷新查看")
        db.execute(
            "UPDATE papers SET stage='read',attempt=attempt+1,error='',error_code='' WHERE id=?",
            (paper_id,),
        )
    request.app.state.paper_pool.submit(process, paper_id)
    return {"id": paper_id}


@router.get("/{paper_id}/files/{name}")
def asset(
    owner: Owner,
    paper_id: PaperId,
    name: Annotated[str, Path(pattern=r"^(original|page\.png)$")],
):
    with database() as db:
        owned(db, owner, paper_id)
    return FileResponse(
        root() / paper_id / "page.png",
        media_type="image/png",
        filename="试卷.png" if name == "original" else None,
        headers={
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


def editable(db, owner, paper_id):
    db.execute("BEGIN IMMEDIATE")
    paper = owned(db, owner, paper_id)
    if paper["stage"] not in ("ready", "failed"):
        raise HTTPException(409, "请等待识别完成")
    return paper


@router.put("/{paper_id}/questions/{position}")
def revise(owner: Owner, paper_id: PaperId, position: int, revision: Revision):
    with database() as db:
        editable(db, owner, paper_id)
        row = db.execute(
            "SELECT q.id,v.revision,v.editor "
            + bank.LATEST
            + " WHERE q.library=? AND q.paper=? AND q.position=?",
            (owner, paper_id, position),
        ).fetchone()
        if not row or row["revision"] != revision.version or row["id"] != revision.id:
            raise HTTPException(409, "题目已更新，请保留修改，重新打开后核对")
        e = revision.model_dump(exclude={"id", "version", "confirm", "reviewed"})
        e["source"] = "manual"
        previous = json.loads(row["editor"])
        e["warnings"] = previous.get("warnings", [])

        if revision.confirm and needs_review(e) and not revision.reviewed:
            raise HTTPException(422, "请明确核对原图与配图疑点后再确认")
        if revision.reviewed:
            e["warnings"] = []
        try:
            bank.snapshot(
                db,
                root() / paper_id,
                row["id"],
                revision.version + 1,
                revision.confirm,
                e,
            )
        except ValueError:
            raise HTTPException(422, "填空标识或答案无效") from None
    return detail(owner, paper_id)


class Add(BaseModel):
    count: int = Field(ge=0, lt=200)


@router.post("/{paper_id}/questions", status_code=201)
def add_question(owner: Owner, paper_id: PaperId, body: Add):
    with database() as db:
        editable(db, owner, paper_id)
        count = db.execute(
            "SELECT COUNT(*) FROM bank_questions WHERE paper=?", (paper_id,)
        ).fetchone()[0]
        if count != body.count:
            raise HTTPException(409, "试卷已更新，请刷新后再补题")
        bank.new_source(
            db,
            root(),
            owner,
            paper_id,
            count,
            {
                "source": "manual",
                "number": "",
                "category": "其他",
                "box": [0.0, 0.0, 1.0, 1.0],
                "blocks": [{"kind": "text", "text": "", "uncertain": []}],
                "warnings": ["请对照原图补全题号、题干、题框和配图"],
            },
        )
    return detail(owner, paper_id)


Key = Annotated[str, Field(pattern=r"^[0-9a-f]{32}$")]


class Move(BaseModel):
    order: list[Key] = Field(min_length=2, max_length=200)
    id: Key
    direction: Literal[-1, 1]


@router.post("/{paper_id}/order")
def move(owner: Owner, paper_id: PaperId, body: Move):
    with database() as db:
        editable(db, owner, paper_id)
        ids = [
            r[0]
            for r in db.execute(
                "SELECT id FROM bank_questions WHERE paper=? ORDER BY position",
                (paper_id,),
            )
        ]
        if ids != body.order or body.id not in ids:
            raise HTTPException(409, "题序已更新，请刷新后核对")
        old = ids.index(body.id)
        target = old + body.direction
        if not 0 <= target < len(ids):
            raise HTTPException(422, "不能移出当前试卷")
        db.execute("UPDATE bank_questions SET position=-1 WHERE id=?", (body.id,))
        db.execute(
            "UPDATE bank_questions SET position=? WHERE id=?", (old, ids[target])
        )
        db.execute("UPDATE bank_questions SET position=? WHERE id=?", (target, body.id))
    return detail(owner, paper_id)
