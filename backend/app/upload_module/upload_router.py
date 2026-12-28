import re
import sqlite3

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.routing import APIRoute

from app.llm_module.llm_service import ModelError
from app.request_guard import same_origin

from . import upload_service


class UploadRoute(APIRoute):
    def get_route_handler(self):
        """统一处理上传与回看接口的访问检查和服务异常。"""
        handle = super().get_route_handler()

        async def respond(request: Request):
            """在读取请求体或调用服务之前执行路由访问检查。"""
            if not same_origin(request) or (
                request.headers.getlist("x-xiaoxiao-request") != ["1"]
            ):
                return JSONResponse({"detail": "只允许同源请求"}, 403)
            try:
                return await handle(request)
            except (upload_service.UploadError, ModelError) as exc:
                return JSONResponse({"detail": exc.detail}, exc.status_code)
            except (OSError, sqlite3.Error):
                return JSONResponse({"detail": "截图存储暂不可用，请稍后重试"}, 500)

        return respond


router = APIRouter(route_class=UploadRoute)


@router.post("/upload", status_code=201)
async def save_upload(request: Request):
    """按截图类型保存经校验的单张原图。"""
    return await upload_service.save_upload(request.headers, request.stream())


@router.get("/upload/query", response_class=StreamingResponse)
def query_recent(request: Request):
    """默认返回分类原图清单，status_only=1 时仅返回编号、状态和类型。"""
    if request.query_params:
        if request.query_params.multi_items() != [("status_only", "1")]:
            raise upload_service.UploadError(400, "仅接受 status_only=1")
        return JSONResponse(upload_service.query_statuses())
    media_type, body = upload_service.query_recent()
    return StreamingResponse(body, media_type=media_type)


def query_id(request: Request) -> int:
    """只允许单个正整数编号，拒绝额外参数。"""
    params = request.query_params
    raw = params.get("id", "")
    if (
        len(params.multi_items()) != 1
        or not re.fullmatch(r"[1-9][0-9]{0,18}", raw)
        or int(raw) > 2**63 - 1
    ):
        raise upload_service.UploadError(400, "请提供唯一有效的题卡编号")
    return int(raw)


async def card_id(request: Request) -> int:
    """读取单个题卡编号并拒绝非空请求体。"""
    key = query_id(request)
    async for chunk in request.stream():
        if chunk:
            raise upload_service.UploadError(400, "题卡操作不接受请求体")
    return key


@router.post("/upload/identify")
def identify_original(request: Request, question_id: int = Depends(card_id)):
    """按编号识别错题截图并返回当前状态，多题截图返回 409。"""
    status = upload_service.identify_original(question_id, request.state.pictures)
    return JSONResponse(
        {"question_id": question_id, "status": status}, 202 if status == 1 else 200
    )


@router.delete("/upload/delete", status_code=204)
def delete_original(question_id: int = Depends(card_id)):
    """仅删除给定编号的题卡。"""
    upload_service.delete_original(question_id)
    return Response(status_code=204)
