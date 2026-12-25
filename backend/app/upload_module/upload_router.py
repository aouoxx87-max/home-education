import sqlite3

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, PlainTextResponse, StreamingResponse
from fastapi.routing import APIRoute
from starlette.concurrency import run_in_threadpool

from . import upload_service
from .llm_identifucation import PictureRecognizer


class UploadRoute(APIRoute):
    def get_route_handler(self):
        handle = super().get_route_handler()

        async def respond(request: Request):
            if not same_origin(request):
                return JSONResponse({"detail": "只允许同源请求"}, 403)
            try:
                return await handle(request)
            except upload_service.UploadError as exc:
                return JSONResponse({"detail": exc.detail}, exc.status_code)
            except (OSError, sqlite3.Error):
                return JSONResponse({"detail": "截图存储暂不可用，请稍后重试"}, 500)

        return respond


def same_origin(request: Request) -> bool:
    headers = request.headers
    expected = f"{request.scope['scheme']}://{headers['host']}"
    origins = headers.getlist("origin")
    return (
        headers.getlist("x-xiaoxiao-request") == ["1"]
        and (origins == [expected] or (request.method == "GET" and not origins))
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


@router.get("/picture/identifucation", response_class=PlainTextResponse)
async def identify_picture(request: Request) -> PlainTextResponse:
    """仅在访问检查通过后，在线程池执行本次识别。"""
    await validate_identification_request(request)
    recognizer: PictureRecognizer = request.state.recognizer
    text = await run_in_threadpool(recognizer.identify_picture)
    return PlainTextResponse(text, headers={"X-Content-Type-Options": "nosniff"})


async def validate_identification_request(request: Request) -> None:
    # 该 GET 会产生费用，拒绝浏览器的推测加载和页面导航。
    hints = ("sec-purpose", "purpose", "x-purpose", "x-moz", "x-middleware-prefetch")
    if any(
        name in request.headers for name in hints
    ) or "navigate" in request.headers.getlist("sec-fetch-mode"):
        raise upload_service.UploadError(403, "不允许预加载或导航触发识别")
    if request.scope["query_string"]:
        raise upload_service.UploadError(400, "识别请求不接受查询参数")
    async for chunk in request.stream():
        if chunk:
            raise upload_service.UploadError(400, "识别请求不接受请求体")
