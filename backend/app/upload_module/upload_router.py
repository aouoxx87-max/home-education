import sqlite3

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.routing import APIRoute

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
            except upload_service.UploadError as exc:
                return JSONResponse({"detail": exc.detail}, exc.status_code)
            except (OSError, sqlite3.Error):
                return JSONResponse({"detail": "截图存储暂不可用，请稍后重试"}, 500)

        return respond


router = APIRouter(route_class=UploadRoute)


@router.post("/upload", status_code=201)
async def save_upload(request: Request):
    return await upload_service.save_upload(request.headers, request.stream())


@router.get("/upload/query", response_class=StreamingResponse)
def query_recent():
    media_type, body = upload_service.query_recent()
    return StreamingResponse(body, media_type=media_type)
