from fastapi import APIRouter, Cookie, Depends, HTTPException

from app.session.router import SESSION_COOKIE
from app.session.service import current_student
from app.subjects import chinese, english, math


def require_student(session: str = Cookie("", alias=SESSION_COOKIE)) -> None:
    if current_student(session) is None:
        raise HTTPException(status_code=401, detail="请先登录")


router = APIRouter(prefix="/subjects", dependencies=[Depends(require_student)])
router.include_router(math.router)
router.include_router(chinese.router)
router.include_router(english.router)
