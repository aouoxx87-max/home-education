import json
import sqlite3
from io import BytesIO
from typing import BinaryIO

from PIL import Image
from pydantic import ValidationError

from app.llm_module.llm_service import PictureService
from app.upload_module import upload_dao, upload_service
from app.upload_module.upload_service import UploadError

from . import multi_dao
from .multi_model import Crop, Regions, Split, Target, Visibility


def original(parent: int) -> bytes:
    """返回指定多题原图，不使用其他图片作为替代。"""
    with upload_dao.database() as db:
        data = multi_dao.image(db, parent)
    if data is None:
        raise UploadError(404, "多题截图不存在或已删除")
    return data


def query(parent: int) -> dict:
    """同一读快照合并分题结果和逐题进度，不读图片，不调用模型。"""
    with upload_dao.database() as db:
        db.execute("BEGIN")
        row = multi_dao.snapshot(db, parent)
        if not row:
            raise UploadError(404, "多题截图不存在或已删除")
        children = multi_dao.crops(db, parent)
    result = json.loads(row["result"]) if row["result"] else {"quality": None, "questions": []}
    for item in result["questions"]:
        item.update(origin_id=None, attempt=0, status=0)
    for child in children:
        result["questions"][child["position"]].update(
            origin_id=child["origin_id"], attempt=child["attempt"],
            regions=json.loads(child["regions"]), status=child["status"],
        )
    for item in result["questions"]:
        state = item.pop("visibility", {})
        item.update(removed=state.get("removed", False), revision=state.get("revision", 0),
                    selected=state.get("selected", True))
        if state.get("attempt") == item["attempt"]:
            item["regions"] = state["regions"]
    return dict(result, phase=row["phase"], version=row["version"])


def identify(parent: int, version: int, pictures: PictureService) -> dict:
    """显式认领当前版本，在写事务外用同一张原图分题一次。"""
    with upload_dao.database() as db:
        db.execute("BEGIN IMMEDIATE")
        if not multi_dao.snapshot(db, parent):
            raise UploadError(404, "多题截图不存在或已删除")
        if not multi_dao.claim_split(db, parent, version):
            raise UploadError(409, "分题状态已变化，请刷新查看")
    committed = False
    try:
        data = original(parent)
        size = oriented_size(data)
        result = parse_split(pictures.split_upload(data, upload_service.image_type(data)[1]))
        with upload_dao.database() as db:
            updated = multi_dao.finish_split(db, parent, version + 1, result, size)
        committed = True
    finally:
        if not committed:
            with upload_dao.database() as db:
                multi_dao.finish_split(db, parent, version + 1, None, (0, 0))
    if not updated:
        raise UploadError(404, "原图已删除，未保存分题结果")
    return query(parent)


def parse_split(raw: str) -> str:
    """按系统约定解析 JSON，只保存结构化内容，错误不携带模型原文。"""
    try:
        result = Split.model_validate_json(raw)
    except ValidationError:
        raise UploadError(502, "分题结果格式不完整，请核对原图后重试") from None
    if not result.questions:
        raise UploadError(422, "未找到题目，请换一张清晰完整的截图")
    return result.model_dump_json()


def oriented_size(data: bytes) -> tuple[int, int]:
    """按浏览器的 EXIF 方向计算画布宽高，不改变原始字节。"""
    with Image.open(BytesIO(data)) as image:
        if image.getexif().get(274) in (5, 6, 7, 8):
            return image.height, image.width
        return image.size


def crop_size(regions: Regions, width: int, height: int) -> tuple[int, int]:
    """按左上向下、右下向上取整的真实像素计算纵向拼接尺寸。"""
    widths = [((r.x + r.w) * width + 999) // 1000 - r.x * width // 1000 for r in regions]
    heights = [((r.y + r.h) * height + 999) // 1000 - r.y * height // 1000 for r in regions]
    return max(widths), sum(heights)


def confirm(parent: int, item: Crop, file: BinaryIO, pictures: PictureService) -> dict:
    """核对用户确认的裁图，短事务认领独立单题编号后复用单题识别链路。"""
    data = upload_service.read_image(file)
    size = oriented_size(data)
    with upload_dao.database() as db:
        db.execute("BEGIN IMMEDIATE")
        row, _ = target(db, parent, item, removed=False)
        if size != crop_size(item.regions, row["width"], row["height"]):
            raise UploadError(422, "裁切图尺寸与题框不符，请重新调整")
        key = multi_dao.claim_crop(db, parent, item, data)
        if key is None:
            raise UploadError(409, "该题已提交，请刷新核对")
    status = upload_service.identify_claimed(key, data, pictures)
    return {"origin_id": key, "position": item.position, "status": status}


def change_visibility(parent: int, item: Visibility) -> dict:
    """在与裁图认领互斥的事务内移除或撤销，拒绝修改已发和已入库的题。"""
    with upload_dao.database() as db:
        db.execute("BEGIN IMMEDIATE")
        _, state = target(db, parent, item, removed=not item.removed)
        child = next((c for c in multi_dao.crops(db, parent) if c["position"] == item.position), None)
        if (child["attempt"] if child else 0) != item.attempt or (child and child["status"]):
            raise UploadError(409, "题目正在识别或进度已变化，请刷新核对")
        if item.removed:
            state = item.model_dump(include={"attempt", "regions", "selected"})
        state.update(removed=item.removed, revision=item.revision + 1)
        multi_dao.set_visibility(db, parent, item.position, state)
    return state


def target(db: sqlite3.Connection, parent: int, item: Target, *, removed: bool) -> tuple[sqlite3.Row, dict]:
    """在写锁内核对快照和原始位置，撤销后旧预览也不能再次认领。"""
    row = multi_dao.snapshot(db, parent)
    if not row or row["phase"] != "ready":
        raise UploadError(404, "分题结果不存在，请返回上传页")
    questions = json.loads(row["result"])["questions"]
    if item.version != row["version"] or item.position >= len(questions):
        raise UploadError(409, "分题结果已变化，请刷新核对")
    state = questions[item.position].get("visibility", {})
    if item.revision != state.get("revision", 0) or removed != state.get("removed", False):
        raise UploadError(409, "该分题已删除或发生变化，请刷新核对")
    return row, state
