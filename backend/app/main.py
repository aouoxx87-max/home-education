import os
from contextlib import asynccontextmanager, closing
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from app.upload_module import upload_dao
from app.upload_module.llm_identifucation import PictureRecognizer
from app.upload_module.upload_router import router


@asynccontextmanager
async def lifespan(app: FastAPI):
    """初始化原图库，并在本次应用生命周期结束时释放识别客户端。"""
    upload_dao.initialize()
    with closing(PictureRecognizer()) as recognizer:
        yield {"recognizer": recognizer}


def create_app(dist: Path) -> FastAPI:
    app = FastAPI(
        title="笑笑错题本",
        routes=router.routes,
        lifespan=lifespan,
        redirect_slashes=False,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    app.middleware("http")(local_only)
    if dist.is_dir():
        if upload_dao.root().resolve().is_relative_to(dist.resolve()):
            raise RuntimeError("截图目录不能位于静态资源中")
        app.mount("/", StaticFiles(directory=dist, html=True), name="frontend")
    return app


async def local_only(request: Request, call_next):
    if not trusted_host(request):
        response = JSONResponse({"detail": "只允许本机访问"}, 403)
    else:
        response = await call_next(request)
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["Cross-Origin-Resource-Policy"] = "same-origin"
    response.headers["Content-Security-Policy"] = "frame-ancestors 'none'"
    return response


def trusted_host(request: Request) -> bool:
    if not request.client or request.client.host not in ("127.0.0.1", "::1"):
        return False
    port = request.scope["server"][1]
    allowed = {
        f"{host}:{port}"
        for host in ("127.0.0.1", "localhost", "ark-vision.localhost", "[::1]")
    }
    # 开发代理保留浏览器的 Host。正式启动不接受开发端口或转发头。
    dev = os.getenv("XINGYA_VITE_PORT", "")
    if dev.isdecimal() and 1024 <= int(dev) <= 65535:
        allowed.add(f"127.0.0.1:{dev}")
    hosts = request.headers.getlist("host")
    return len(hosts) == 1 and hosts[0] in allowed


app = create_app(Path(__file__).resolve().parents[2] / "frontend" / "dist")
