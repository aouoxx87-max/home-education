import json
import re
from collections.abc import AsyncIterable, Iterator
from io import BytesIO
from pathlib import Path
from secrets import token_hex
from struct import error as StructError
from typing import BinaryIO

from PIL import Image
from simplejpeg import decode_jpeg
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import Headers, UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from app.subjects.math.papers.storage import root

from . import upload_dao
from .entity import OriginalQuestion

LIMIT = 16 * 1024 * 1024
PNG = b"\x89PNG\r\n\x1a\n"
JPEG = b"\xff\xd8\xff"


class UploadError(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def path_for(owner: str) -> Path:
    if not re.fullmatch(r"[0-9a-f]{64}", owner):
        raise UploadError(401, "截图库凭证无效，请重新登录")
    return root() / "originals" / (owner + ".sqlite3")


def read_image(file: BinaryIO) -> bytes:
    data = file.read(LIMIT + 1)
    if len(data) > LIMIT:
        raise UploadError(413, "图片不能超过 16 MiB")
    if not data:
        raise UploadError(422, "图片为空")
    if not data.startswith((PNG, JPEG)):
        raise UploadError(415, "仅支持 JPG 或 PNG 格式")
    try:
        stream = BytesIO(data)
        with Image.open(stream, formats=("JPEG", "PNG")) as image:
            if image.width * image.height > 24_000_000:
                raise UploadError(422, "图片不能超过 2400 万像素")
            if getattr(image, "n_frames", 1) != 1:
                raise UploadError(422, "仅支持单帧图片")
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
                raise UploadError(422, "图片损坏，无法完整读取")
        with Image.open(BytesIO(data), formats=("JPEG", "PNG")) as image:
            image.load()
    except Image.DecompressionBombError:
        raise UploadError(422, "图片不能超过 2400 万像素") from None
    except (OSError, ValueError, SyntaxError, StructError, OverflowError, IndexError):
        raise UploadError(422, "图片损坏，无法完整读取") from None
    return data


def metadata(row: OriginalQuestion) -> dict[str, int | str]:
    return {
        "question_id": row.question_id,
        "create_time": row.create_time.replace(" ", "T") + "Z",
    }


def store(path: Path, file: BinaryIO) -> dict[str, int | str]:
    return metadata(upload_dao.save_original(path, read_image(file)))


async def save_upload(
    owner: str, headers: Headers, stream: AsyncIterable[bytes]
) -> dict[str, int | str]:
    path = path_for(owner)
    if (
        headers.get("content-type", "").partition(";")[0].strip().lower()
        != "multipart/form-data"
    ):
        raise UploadError(422, "请通过表单提交一张图片")

    # Bound spool usage even for chunked requests; allow ordinary multipart framing
    # in addition to the exact image limit checked by read_image.
    async def limited_stream():
        size = 0
        async for chunk in stream:
            size += len(chunk)
            if size > LIMIT + 64 * 1024:
                raise UploadError(413, "图片或表单过大（图片上限 16 MiB）")
            yield chunk

    form = None
    try:
        form = await MultiPartParser(
            headers, limited_stream(), max_files=1, max_fields=0
        ).parse()
    except MultiPartException:
        raise UploadError(422, "仅可提交一个 image 文件字段") from None
    else:
        file = form.get("image")
        if not isinstance(file, UploadFile):
            raise UploadError(422, "仅可提交一个 image 文件字段")
        return await run_in_threadpool(store, path, file.file)
    finally:
        if form is not None:
            await form.close()


def query_recent(owner: str) -> tuple[str, Iterator[bytes]]:
    return encode_recent(upload_dao.query_recent(path_for(owner)))


def encode_recent(rows: list[OriginalQuestion]) -> tuple[str, Iterator[bytes]]:
    boundary = token_hex(24)
    items = []
    parts = []
    for row in rows:
        name = f"image_{row.question_id}"
        items.append({**metadata(row), "image": name})
        if row.image.startswith(PNG):
            ext, mime = "png", "image/png"
        elif row.image.startswith(JPEG):
            ext, mime = "jpg", "image/jpeg"
        else:
            raise UploadError(500, "存储的图片无法读取")
        parts.extend(
            (
                (
                    f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; filename="{name}.{ext}"\r\n'
                    f"Content-Type: {mime}\r\n\r\n"
                ).encode(),
                row.image,
                b"\r\n",
            )
        )
    manifest = (
        f'--{boundary}\r\nContent-Disposition: form-data; name="items"\r\n\r\n'
        + json.dumps(items)
        + "\r\n"
    ).encode()
    # Send the BLOBs directly instead of joining another ~48 MiB response buffer.
    return "multipart/form-data; boundary=" + boundary, iter(
        [manifest, *parts, f"--{boundary}--\r\n".encode()]
    )
