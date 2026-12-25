import sqlite3

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.routing import APIRoute

from app.subjects import require_student

from . import upload_service


# 在路由层统一处理错误并禁止缓存，这样也能覆盖进入端点前的鉴权失败。
class PrivateRoute(APIRoute):
    """Also protect failures raised before the endpoint, including login checks."""

    # 注册路由时取得父类的处理函数 handle，返回包装它的 private。
    def get_route_handler(self):
        handle = super().get_route_handler()

        # 每次请求由 handle 先执行依赖校验，通过后才调用端点。
        # 响应流在 private 返回后才发送，发送时的异常不在这里捕获。
        async def private(request):
            try:
                response = await handle(request)
            except (HTTPException, upload_service.UploadError) as exc:
                response = JSONResponse({"detail": exc.detail}, exc.status_code)
            except (OSError, sqlite3.Error):
                response = JSONResponse({"detail": "截图存储暂不可用，请稍后重试"}, 500)
            response.headers["Cache-Control"] = "private, no-store"
            return response

        return private


# 两个端点共用 require_student 校验登录状态，并由 PrivateRoute 包装。
router = APIRouter(
    prefix="/math/upload",
    dependencies=[Depends(require_student)],
    route_class=PrivateRoute,
)


# POST 将请求头和请求体流交给服务层，由它解析表单并保存原图。
@router.post("", status_code=201)
async def save_upload(request: Request):
    return await upload_service.save_upload(request.headers, request.stream())


# GET 按服务层给出的媒体类型，流式返回所有登录用户共享的最近三张截图清单和原图。
@router.get("/query")
def query_recent():
    media_type, body = upload_service.query_recent()
    return StreamingResponse(body, media_type=media_type)
