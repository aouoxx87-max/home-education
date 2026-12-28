import os
from contextlib import asynccontextmanager, closing
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from app.llm_module.llm_router import GENERATE_PATH
from app.llm_module.llm_router import router as llm_router
from app.llm_module.llm_service import PictureService
from app.multi_module.multi_router import router as multi_router
from app.notebook_module.notebook_router import router as notebook_router
from app.question_module.question_router import router as question_router
from app.upload_module import upload_dao
from app.upload_module.upload_router import router as upload_router


@asynccontextmanager
async def lifespan(app: FastAPI):
    """初始化原图库，并在本次应用生命周期结束时释放模型接口共享的客户端。"""
    with upload_dao.exclusive_storage(), closing(PictureService()) as pictures:
        yield {"pictures": pictures}


def create_app(dist: Path) -> FastAPI:
    """先注册上传、题目、错题本和模型路由，再挂载可选的静态页面。"""
    app = FastAPI(
        title="笑笑错题本",
        routes=[*upload_router.routes, *multi_router.routes, *question_router.routes, *notebook_router.routes, *llm_router.routes],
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
    """限定本机访问并统一设置缓存与页面嵌入策略。"""
    generation = request.scope["path"] == GENERATE_PATH
    try:
        if not trusted_host(request):
            response = JSONResponse({"detail": "只允许本机访问"}, 403)
        else:
            response = await call_next(request)
    finally:
        # Uvicorn 在发送响应头时从原始 scope 拼接访问日志，异常响应也须清除题目。
        if generation:
            request.scope["query_string"] = b""
    if generation:
        response.headers["Referrer-Policy"] = "no-referrer"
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
