"""Original screenshots, independent of paper recognition and the question bank."""

import json
import logging
import re
import sqlite3
from io import BytesIO
from pathlib import Path
from secrets import token_hex
from struct import error as StructError
from tempfile import TemporaryDirectory
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.routing import APIRoute
from PIL import Image
from simplejpeg import decode_jpeg
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from app.subjects import require_student
from app.subjects.math.papers import library
from app.subjects.math.papers.storage import database_at, root

LIMIT = 16 * 1024 * 1024
PNG = b"\x89PNG\r\n\x1a\n"
JPEG = b"\xff\xd8\xff"
CACHE = "private, no-store"


class PrivateRoute(APIRoute):
    """Also protect failures raised before the endpoint (including either auth check)."""

    def get_route_handler(self):
        handle = super().get_route_handler()

        async def private(request):
            try:
                response = await handle(request)
            except HTTPException as exc:
                response = JSONResponse({"detail": exc.detail}, exc.status_code)
            except (OSError, sqlite3.Error):
                response = JSONResponse({"detail": "截图存储暂不可用，请稍后重试"}, 500)
            response.headers["Cache-Control"] = CACHE
            return response

        return private


router = APIRouter(
    prefix="/math/upload",
    dependencies=[Depends(require_student)],
    route_class=PrivateRoute,
)
Owner = Annotated[str, Depends(library)]


def path_for(owner):
    if not re.fullmatch(r"[0-9a-f]{64}", owner):
        raise HTTPException(401, "截图库凭证无效，请重新登录")
    return root() / "originals" / (owner + ".sqlite3")


def read_image(file):
    data = file.read(LIMIT + 1)
    if len(data) > LIMIT:
        raise HTTPException(413, "图片不能超过 16 MiB")
    if not data:
        raise HTTPException(422, "图片为空")
    if not data.startswith((PNG, JPEG)):
        raise HTTPException(415, "仅支持 JPG 或 PNG 格式")
    try:
        stream = BytesIO(data)
        with Image.open(stream, formats=("JPEG", "PNG")) as image:
            if image.width * image.height > 24_000_000:
                raise HTTPException(422, "图片不能超过 2400 万像素")
            if getattr(image, "n_frames", 1) != 1:
                raise HTTPException(422, "仅支持单帧图片")
            if image.format == "JPEG":
                # Unlike a display decoder, reject recoverable entropy/scan errors.
                decode_jpeg(
                    data,
                    colorspace="CMYK" if image.mode == "CMYK" else "RGB",
                    strict=True,
                )
                return data
            image.verify()
            # Pillow's PNG verifier stops at the IEND header, before its CRC.
            # Check that final chunk too, without trimming any trailing metadata.
            if (
                image.format == "PNG"
                and data[stream.tell() - 8 : stream.tell() + 4]
                != b"\0\0\0\0IEND\xaeB`\x82"
            ):
                raise HTTPException(422, "图片损坏，无法完整读取")
        with Image.open(BytesIO(data), formats=("JPEG", "PNG")) as image:
            image.load()
    except Image.DecompressionBombError:
        raise HTTPException(422, "图片不能超过 2400 万像素") from None
    except (OSError, ValueError, SyntaxError, StructError, OverflowError, IndexError):
        raise HTTPException(422, "图片损坏，无法完整读取") from None
    return data


def store(path, file):
    data = read_image(file)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        path.stat()
    except FileNotFoundError:
        # Publish only a committed and closed database. A hard link is atomic
        # and cannot replace a competing first writer's file. Clean up only our
        # own staging directory, never the public library or its journal.
        staging = TemporaryDirectory(prefix=".creating-", dir=path.parent)
        try:
            candidate = Path(staging.name) / "initial.sqlite3"
            receipt = insert_original(candidate, data, initialize=True)
            try:
                path.hardlink_to(candidate)
            except FileExistsError:
                # The candidate's receipt is not ours to return: append once
                # to the winner and use only the committed canonical receipt.
                return insert_original(path, data)
            return receipt
        finally:
            try:
                staging.cleanup()
            except OSError:
                # Cleanup is housekeeping: preserve both the business result
                # and any original commit/publish failure. Do not log paths.
                logging.getLogger(__name__).warning("截图私有暂存目录清理未完成")
    return insert_original(path, data)


def insert_original(path, data, *, initialize=False):
    with database_at(path) as db:
        db.execute("BEGIN IMMEDIATE")
        if initialize:
            db.execute("""CREATE TABLE t_original_question(
                question_id INTEGER PRIMARY KEY AUTOINCREMENT, image BLOB NOT NULL,
                create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)""")
            db.execute("""CREATE INDEX original_recent
                ON t_original_question(create_time DESC, question_id DESC)""")
        key = db.execute(
            "INSERT INTO t_original_question(image) VALUES (?)", (data,)
        ).lastrowid
        created = db.execute(
            "SELECT create_time FROM t_original_question WHERE question_id=?", (key,)
        ).fetchone()[0]
    return metadata(key, created)


def metadata(key, created):
    return {"question_id": key, "create_time": created.replace(" ", "T") + "Z"}


@router.post("", status_code=201)
async def save_upload(request: Request, owner: Owner):
    path = path_for(owner)
    if (
        request.headers.get("content-type", "").partition(";")[0].strip().lower()
        != "multipart/form-data"
    ):
        raise HTTPException(422, "请通过表单提交一张图片")

    # Bound spool usage even for chunked requests; allow ordinary multipart framing
    # in addition to the exact image limit checked by read_image.
    async def limited_stream():
        size = 0
        async for chunk in request.stream():
            size += len(chunk)
            if size > LIMIT + 64 * 1024:
                raise HTTPException(413, "图片或表单过大（图片上限 16 MiB）")
            yield chunk

    try:
        form = await MultiPartParser(
            request.headers, limited_stream(), max_files=1, max_fields=0
        ).parse()
    except MultiPartException:
        raise HTTPException(422, "仅可提交一个 image 文件字段") from None
    try:
        file = form.get("image")
        if not isinstance(file, UploadFile):
            raise HTTPException(422, "仅可提交一个 image 文件字段")
        return await run_in_threadpool(store, path, file.file)
    finally:
        await form.close()


@router.get("/query")
def query_recent(owner: Owner):
    path = path_for(owner)
    try:
        path.stat()
    except FileNotFoundError:
        return encode_recent([])
    with database_at(path, readonly=True) as db:
        rows = db.execute("""SELECT question_id,create_time,image FROM t_original_question
            ORDER BY create_time DESC,question_id DESC LIMIT 3""").fetchall()
    return encode_recent(rows)


def encode_recent(rows):
    boundary = token_hex(24)
    items = []
    parts = []
    for key, created, image in rows:
        name = f"image_{key}"
        items.append({**metadata(key, created), "image": name})
        if image.startswith(PNG):
            ext, mime = "png", "image/png"
        elif image.startswith(JPEG):
            ext, mime = "jpg", "image/jpeg"
        else:
            raise HTTPException(500, "存储的图片无法读取")
        parts.extend(
            (
                (
                    f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; filename="{name}.{ext}"\r\n'
                    f"Content-Type: {mime}\r\n\r\n"
                ).encode(),
                image,
                b"\r\n",
            )
        )
    manifest = (
        f'--{boundary}\r\nContent-Disposition: form-data; name="items"\r\n\r\n'
        + json.dumps(items)
        + "\r\n"
    ).encode()
    # Send the BLOBs directly instead of joining another ~48 MiB response buffer.
    return StreamingResponse(
        iter([manifest, *parts, f"--{boundary}--\r\n".encode()]),
        media_type="multipart/form-data; boundary=" + boundary,
    )
