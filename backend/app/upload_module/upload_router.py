import sqlite3

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.routing import APIRoute

from . import upload_service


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


router = APIRouter(prefix="/upload", route_class=UploadRoute)


@router.post("", status_code=201)
async def save_upload(request: Request):
    return await upload_service.save_upload(request.headers, request.stream())


@router.get("/query", response_class=StreamingResponse)
def query_recent():
    media_type, body = upload_service.query_recent()
    return StreamingResponse(body, media_type=media_type)
