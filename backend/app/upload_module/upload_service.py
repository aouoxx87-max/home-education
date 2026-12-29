import json
import logging
import sqlite3
from collections.abc import AsyncIterable, Callable, Iterator
from contextlib import asynccontextmanager
from dataclasses import replace
from io import BytesIO
from secrets import token_hex
from struct import error as StructError
from typing import BinaryIO

from PIL import Image
from simplejpeg import decode_jpeg
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import Headers, UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from app.llm_module.figure import draw_upload, drawing_prompt
from app.llm_module.llm_service import ModelError, PictureService
from app.question_module import question_dao, question_service
from app.question_module.question_model import Question

from . import upload_dao
from .upload_model import OriginalQuestion, UploadType

logger = logging.getLogger(__name__)
LIMIT = 16 * 1024 * 1024
PNG = b"\x89PNG\r\n\x1a\n"
JPEG = b"\xff\xd8\xff"


class UploadError(Exception):
    def __init__(self, status_code: int, detail: str):
        """携带可公开的错误码和说明。"""
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def read_image(file: BinaryIO) -> bytes:
    """检查文件大小、帧数、像素和文件完整性。"""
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
    """统一返回编号和 UTC 秒级时间。"""
    return {
        "question_id": row.question_id,
        "create_time": row.create_time.replace(" ", "T") + "Z",
    }


def store(file: BinaryIO, kind: UploadType) -> dict[str, int | str]:
    """校验并按所选类型保存一张原图。"""
    return metadata(upload_dao.save_original(read_image(file), kind))


async def save_upload(
    headers: Headers, stream: AsyncIterable[bytes]
) -> dict[str, int | str]:
    """流式解析单文件和可选类型，旧客户端未传类型时按错题截图处理。"""
    async with image_form(headers, stream, "type") as (file, field):
        kind = "single" if field is None else field
        if kind not in ("single", "multi"):
            raise UploadError(422, "type 只允许 single 或 multi")
        return await run_in_threadpool(store, file, kind)


@asynccontextmanager
async def image_form(headers: Headers, stream: AsyncIterable[bytes], field: str):
    """限制一个 image 和至多一个指定文本字段，消费完毕关闭上传文件。"""
    if (
        headers.get("content-type", "").partition(";")[0].strip().lower()
        != "multipart/form-data"
    ):
        raise UploadError(422, "请通过表单提交一张图片")

    # Bound spool usage even for chunked requests; allow ordinary multipart framing
    # in addition to the exact image limit checked by read_image.
    async def limited_stream():
        """限制含分段边界的整个请求体。"""
        size = 0
        async for chunk in stream:
            size += len(chunk)
            if size > LIMIT + 64 * 1024:
                raise UploadError(413, "图片或表单过大（图片上限 16 MiB）")
            yield chunk

    form = None
    try:
        form = await MultiPartParser(
            headers, limited_stream(), max_files=1, max_fields=1
        ).parse()
    except MultiPartException:
        raise UploadError(422, "请提交一个 image 文件和至多一个文本字段") from None
    else:
        file = form.get("image")
        if not isinstance(file, UploadFile) or len(form.multi_items()) != (2 if field in form else 1):
            raise UploadError(422, "仅可提交一个 image 文件字段")
        yield file.file, form.get(field)
    finally:
        if form is not None:
            await form.close()


def query_recent() -> tuple[str, Iterator[bytes]]:
    """准备最近六张图片的分段响应。"""
    return encode_recent(upload_dao.query_recent())


def encode_recent(rows: list[OriginalQuestion]) -> tuple[str, Iterator[bytes]]:
    """以清单关联原始二进制分段。"""
    boundary = token_hex(24)
    items = []
    parts = []
    for row in rows:
        name = f"image_{row.question_id}"
        items.append({**metadata(row), "image": name, "status": row.status or 0, "type": row.type})
        ext, mime = image_type(row.image)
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
    # Send the BLOBs directly instead of joining another ~96 MiB response buffer.
    return "multipart/form-data; boundary=" + boundary, iter(
        [manifest, *parts, f"--{boundary}--\r\n".encode()]
    )


def image_type(data: bytes) -> tuple[str, str]:
    """按存储字节确定扩展名和 MIME 类型。"""
    if data.startswith(PNG):
        return "png", "image/png"
    if data.startswith(JPEG):
        return "jpg", "image/jpeg"
    raise UploadError(500, "存储的图片无法读取")


def query_statuses() -> list[dict[str, int | str]]:
    """构造包含分类、不含原图的轻量列表。"""
    return [
        {"question_id": key, "status": status or 0, "type": kind}
        for key, status, kind in upload_dao.query_statuses()
    ]


def identify_original(question_id: int, pictures: PictureService) -> int:
    """仅对已认领的错题截图执行识别和可选配图，同一事务完成状态更新和题目写入。"""
    claimed = upload_dao.claim(question_id)
    if claimed is None:
        raise UploadError(404, "题卡不存在")
    if claimed == "multi":
        raise UploadError(409, "请从多题识别页面进行分题")
    if isinstance(claimed, int):
        return claimed

    return identify_claimed(question_id, claimed, pictures)


def identify_claimed(question_id: int, claimed: bytes, pictures: PictureService) -> int:
    """复用已提交的认领，事务外识别和按需绘图，原子完成题目与原图状态。"""
    def ensure_identifying() -> None:
        """每次 SDK 外发前短读实际原图或裁图；存储错误不走模型容错。"""
        try:
            active = upload_dao.is_identifying(question_id)
        except (sqlite3.Error, OSError) as exc:
            raise UploadError(500, "截图存储暂不可用，请稍后重试") from exc
        if not active:
            raise UploadError(404, "题卡已删除或识别已取消")

    committed = False
    try:
        _, mime = image_type(claimed)
        context = pictures.identify_upload(claimed, mime, before_send=ensure_identifying)
        question = question_service.parse_question(question_id, context)
        if not any((text or "").strip() for text in (question.question_text, question.answer_text, question.analysis)):
            raise UploadError(502, "没有识别出有效题目，本次未入库")
        question = with_figure(question, claimed, mime, pictures, ensure_identifying)
        with upload_dao.database() as db:
            updated = upload_dao.finish(db, question_id, 2)
            if updated:
                question_dao.save_question(db, question)
        committed = True
    finally:
        # 提交本身也可能失败，须等原事务回滚后再释放认领。
        if not committed:
            with upload_dao.database() as db:
                upload_dao.finish(db, question_id, 0)
    if not updated:
        raise UploadError(404, "题卡已删除")
    return 2


def delete_original(question_id: int) -> None:
    """删除指定题卡，重复删除按不存在处理。"""
    if not upload_dao.delete_original(question_id):
        raise UploadError(404, "题卡不存在")


def with_figure(
    question: Question, image: bytes, mime: str, pictures: PictureService, before_send: Callable[[], None]
) -> Question:
    """仅为本次识别要求配图的题目绘制一次，配图失败仍保留文字。"""
    if not any(
        question_service.extract_tag(question.context, name) == "true"
        for name in ("requires_image", "has_figure")
    ):
        logger.info("upload_figure skipped=not_requested")
        return question
    if not question.question_text:
        logger.warning("upload_figure skipped=missing_question_text")
        return question

    try:
        prompt = drawing_prompt(question.question_text)
        svg = draw_upload(pictures, image, mime, prompt, before_send=before_send)
    except ModelError as exc:
        logger.warning("upload_figure skipped=model_error status=%d", exc.status_code)
        return question
    return replace(question, svg=svg, user_prompt=prompt) if svg else question
