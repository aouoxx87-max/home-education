import re

from fastapi import APIRouter, Depends, Request, Response
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool

from app.upload_module.upload_router import UploadRoute, card_id, query_id
from app.upload_module.upload_service import UploadError, image_form, image_type

from . import multi_service
from .multi_model import Crop, Visibility

router = APIRouter(prefix="/multi", route_class=UploadRoute)


@router.get("/query")
def query(parent: int = Depends(card_id)):
    """只读多题截图的分题版本、题目和入库进度。"""
    return multi_service.query(parent)


@router.get("/image")
def image(parent: int = Depends(card_id)):
    """按实际文件类型返回整张多题原图。"""
    data = multi_service.original(parent)
    return Response(data, media_type=image_type(data)[1])


@router.post("/identify")
def identify(request: Request, parent: int = Depends(card_id)):
    """单次分题要求客户端提供刚读取的版本，拒绝重复或过期请求。"""
    versions = request.headers.getlist("if-match")
    if len(versions) != 1 or not re.fullmatch(r'"(0|[1-9][0-9]{0,9})"', versions[0]):
        raise UploadError(400, "请先获取分题版本")
    return multi_service.identify(parent, int(versions[0][1:-1]), request.state.pictures)


@router.post("/confirm")
async def confirm(request: Request, parent: int = Depends(query_id)):
    """只接收一份已确认的题框信息和对应的 Canvas 裁图。"""
    async with image_form(request.headers, request.stream(), "item") as (file, field):
        try:
            item = Crop.model_validate_json(field or "")
        except ValidationError:
            raise UploadError(422, "请提供有效的题目位置、提交版本和一至四个题框") from None
        return await run_in_threadpool(
            multi_service.confirm, parent, item, file, request.state.pictures
        )


@router.post("/visibility")
def change_visibility(item: Visibility, parent: int = Depends(query_id)):
    """只更改指定分题的可见性，沿用上传模块的本机同源校验。"""
    return multi_service.change_visibility(parent, item)
