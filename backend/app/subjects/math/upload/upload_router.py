import sqlite3
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.routing import APIRoute

from app.subjects import require_student
from app.subjects.math.papers import library

from . import upload_service


class PrivateRoute(APIRoute):
    """Also protect failures raised before the endpoint (including either auth check)."""

    def get_route_handler(self):
        handle = super().get_route_handler()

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


router = APIRouter(
    prefix="/math/upload",
    dependencies=[Depends(require_student)],
    route_class=PrivateRoute,
)
Owner = Annotated[str, Depends(library)]


@router.post("", status_code=201)
async def save_upload(request: Request, owner: Owner):
    return await upload_service.save_upload(owner, request.headers, request.stream())


@router.get("/query")
def query_recent(owner: Owner):
    media_type, body = upload_service.query_recent(owner)
    return StreamingResponse(body, media_type=media_type)
