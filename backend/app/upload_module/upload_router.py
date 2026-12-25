import sqlite3

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, PlainTextResponse, StreamingResponse
from fastapi.routing import APIRoute
from starlette.concurrency import run_in_threadpool

from . import upload_service
from .llm_identifucation import PictureRecognizer

IDENTIFICATION_PATH = "/picture/identifucation"


class UploadRoute(APIRoute):
    def get_route_handler(self):
        """仅对识别 GET 免除上传标记，统一处理来源检查和服务异常。"""
        handle = super().get_route_handler()
        requires_marker = self.path != IDENTIFICATION_PATH or self.methods != {"GET"}

        async def respond(request: Request):
            """在读取请求体或调用服务之前执行路由访问检查。"""
            if not same_origin(request) or (
                requires_marker
                and request.headers.getlist("x-xiaoxiao-request") != ["1"]
            ):
                return JSONResponse({"detail": "只允许同源请求"}, 403)
            try:
                return await handle(request)
            except upload_service.UploadError as exc:
                return JSONResponse({"detail": exc.detail}, exc.status_code)
            except (OSError, sqlite3.Error):
                return JSONResponse({"detail": "截图存储暂不可用，请稍后重试"}, 500)

        return respond


def same_origin(request: Request) -> bool:
    """校验同源信息，GET 允许省略 Origin。"""
    headers = request.headers
    expected = f"{request.scope['scheme']}://{headers['host']}"
    origins = headers.getlist("origin")
    return (
        (origins == [expected] or (request.method == "GET" and not origins))
        and all(site == "same-origin" for site in headers.getlist("sec-fetch-site"))
        and all(ref.startswith(expected + "/") for ref in headers.getlist("referer"))
    )


router = APIRouter(route_class=UploadRoute)


@router.post("/upload", status_code=201)
async def save_upload(request: Request):
    return await upload_service.save_upload(request.headers, request.stream())


@router.get("/upload/query", response_class=StreamingResponse)
def query_recent():
    media_type, body = upload_service.query_recent()
    return StreamingResponse(body, media_type=media_type)


@router.get(IDENTIFICATION_PATH, response_class=PlainTextResponse)
async def identify_picture(request: Request) -> PlainTextResponse:
    """仅在访问检查通过后，在线程池执行本次识别。"""
    await validate_identification_request(request)
    recognizer: PictureRecognizer = request.state.recognizer
    text = await run_in_threadpool(recognizer.identify_picture)
    return PlainTextResponse(text, headers={"X-Content-Type-Options": "nosniff"})


async def validate_identification_request(request: Request) -> None:
    """拒绝浏览器被动加载、来源歧义及携带业务参数的识别请求。"""
    if not direct_request(request):
        raise upload_service.UploadError(403, "不允许预加载、导航或子资源触发识别")
    if request.scope["query_string"]:
        raise upload_service.UploadError(400, "识别请求不接受查询参数")
    async for chunk in request.stream():
        if chunk:
            raise upload_service.UploadError(400, "识别请求不接受请求体")


def direct_request(request: Request) -> bool:
    """允许不带浏览器元数据的本机客户端，拒绝重复或不安全的加载提示。"""
    headers = request.headers
    hints = ("sec-purpose", "purpose", "x-purpose", "x-moz", "x-middleware-prefetch")
    return (
        not any(name in headers for name in hints)
        and "sec-fetch-user" not in headers
        and len(headers.getlist("referer")) <= 1
        and len(headers.getlist("sec-fetch-site")) <= 1
        and headers.getlist("sec-fetch-mode") in ([], ["cors"], ["same-origin"])
        and headers.getlist("sec-fetch-dest") in ([], ["empty"])
    )
