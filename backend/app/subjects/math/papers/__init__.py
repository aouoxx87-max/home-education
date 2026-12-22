import hashlib
import io
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import (
    APIRouter,
    Cookie,
    Depends,
    HTTPException,
    Path,
    Query,
    Request,
    Response,
    UploadFile,
)
from fastapi.responses import FileResponse
from PIL import Image

from app.session.router import SESSION_COOKIE, LIBRARY_COOKIE
from app.session.service import sessions

from . import bank
from .images import save_figures
from .models import Revision
from .storage import database, detail, initialize, owned, process, root


@asynccontextmanager
async def lifespan(app):
    initialize()
    with ThreadPoolExecutor(max_workers=1) as pool:
        app.state.paper_pool = pool
        yield


router = APIRouter(prefix="/papers", lifespan=lifespan)


def library(
    response: Response,
    session: str = Cookie("", alias=SESSION_COOKIE),
    paper_library: str = Cookie("", alias=LIBRARY_COOKIE),
) -> str:
    response.headers["Cache-Control"] = "no-store"
    # Both secrets are required. Keep the durable library across a fresh login.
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
            """
            SELECT p.id,p.name,p.stage,p.created,COUNT(q.position) AS total,
                   COUNT(q.position) FILTER (WHERE v.confirmed=0) AS pending
            FROM papers p LEFT JOIN bank_questions q ON p.id=q.paper LEFT JOIN question_versions v ON v.question_id=q.id AND v.revision=(SELECT MAX(revision) FROM question_versions WHERE question_id=q.id)
            WHERE p.owner=? GROUP BY p.id ORDER BY p.rowid DESC
        """,
            (owner,),
        )
        return [dict(row) for row in rows]


@router.post("", status_code=202)
def upload(
    request: Request,
    owner: Owner,
    file: UploadFile,
    mode: Literal["single", "page"] = "page",
    rotation: Annotated[int, Query(ge=0, le=270, multiple_of=90)] = 0,
):
    data = validate_upload(file)
    digest = hashlib.sha256(
        (b"single:" if mode == "single" else b"") + data
    ).hexdigest()
    paper_id = uuid4().hex
    with database() as db:
        inserted = db.execute(
            "INSERT OR IGNORE INTO papers(id,owner,digest,name,size,rotation,mode) VALUES(?,?,?,?,?,?,?)",
            (
                paper_id,
                owner,
                digest,
                (file.filename or "试卷")[:200],
                len(data),
                rotation,
                mode,
            ),
        )
        if not inserted.rowcount:
            existing = db.execute(
                "SELECT id FROM papers WHERE owner=? AND digest=? AND rotation=?",
                (owner, digest, rotation),
            ).fetchone()
            return {"id": existing["id"]}
        folder = root() / paper_id
        folder.mkdir(mode=0o700)
        (folder / "original").write_bytes(data)
    request.app.state.paper_pool.submit(process, paper_id, rotation)
    return {"id": paper_id}


def validate_upload(file: UploadFile) -> bytes:
    limit = 16 * 1024 * 1024
    data = file.file.read(limit + 1)
    if len(data) > limit:
        raise HTTPException(413, "图片不能超过 16 MB")
    try:
        with Image.open(io.BytesIO(data), formats=["PNG", "JPEG"]) as image:
            if (
                image.width * image.height > 24000000
                or min(image.size) < 100
                or max(image.size) > min(image.size) * 8
            ):
                raise HTTPException(422, "请使用 2400 万像素以内的清晰整页照片")
            image.load()
    except (OSError, ValueError, Image.DecompressionBombError):
        raise HTTPException(422, "请选择有效的 JPG 或 PNG 图片")
    return data


@router.get("/{paper_id}")
def get_paper(owner: Owner, paper_id: PaperId):
    return detail(owner, paper_id)


@router.post("/{paper_id}/retry", status_code=202)
def retry(request: Request, owner: Owner, paper_id: PaperId):
    with database() as db:
        paper = owned(db, owner, paper_id)
        reset = db.execute(
            "UPDATE papers SET stage='correct',boxes='[]',error='' WHERE id=? AND stage='failed'",
            (paper_id,),
        )
    if reset.rowcount:
        request.app.state.paper_pool.submit(process, paper_id, paper["rotation"])
    return {"id": paper_id}


@router.get("/{paper_id}/files/{name}")
def asset(
    owner: Owner,
    paper_id: PaperId,
    name: Annotated[str, Path(pattern=r"^(original|page\.png|[0-9a-f]{64}\.png)$")],
):
    with database() as db:
        paper = owned(db, owner, paper_id)
    path = root() / paper_id / name
    if not path.is_file():
        raise HTTPException(404, "图片不存在")
    return FileResponse(
        path,
        filename=paper["name"] if name == "original" else None,
        headers={
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.put("/{paper_id}/questions/{position}")
def revise(owner: Owner, paper_id: PaperId, position: int, revision: Revision):
    with database() as db:
        paper = owned(db, owner, paper_id)
        if paper["stage"] != "ready":
            raise HTTPException(409, "请等待识别完成")
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "SELECT q.id,v.revision "
            + bank.LATEST
            + " WHERE q.library=? AND q.paper=? AND q.position=?",
            (owner, paper_id, position),
        ).fetchone()
        if not row or row["revision"] != revision.version:
            raise HTTPException(409, "题目已更新，请保留修改，重新打开后核对")
        save_figures(root() / paper_id, revision)
        try:
            bank.snapshot(
                db,
                root() / paper_id,
                row["id"],
                revision.version + 1,
                revision.confirm,
                revision.model_dump(exclude={"version", "confirm"}),
            )
        except ValueError as e:
            raise HTTPException(422, str(e)) from e
    return detail(owner, paper_id)
