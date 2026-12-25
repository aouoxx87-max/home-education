from pathlib import Path

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from app.session.router import router as session_router
from app.subjects import router as subjects_router
from app.subjects.math.upload.upload_router import router as originals_router

app = FastAPI(title="笑笑错题本")
app.include_router(originals_router)
app.include_router(session_router, prefix="/api")
app.include_router(subjects_router, prefix="/api")

# 静态文件挂载在根路径，需要排在所有 API 路由之后。
dist = Path(__file__).resolve().parents[2] / "frontend" / "dist"
if dist.is_dir():
    app.mount("/", StaticFiles(directory=dist, html=True), name="frontend")
