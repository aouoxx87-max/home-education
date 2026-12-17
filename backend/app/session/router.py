import os

from fastapi import APIRouter, Cookie, Response

from app.session import service
from app.session.schemas import Credentials, Student

SESSION_COOKIE = os.getenv("XINGYA_SESSION_COOKIE", "session")
router = APIRouter(tags=["会话"])


@router.post("/session")
async def login(
    credentials: Credentials,
    response: Response,
    session: str = Cookie("", alias=SESSION_COOKIE),
) -> Student:
    token = service.start_session(credentials, session)
    response.set_cookie(
        key=SESSION_COOKIE,
        value=token,
        max_age=service.SESSION_SECONDS,
        httponly=True,
        samesite="lax",
    )
    return service.demo_student


@router.get("/session")
async def current_student(
    response: Response, session: str = Cookie("", alias=SESSION_COOKIE)
) -> Student | None:
    response.headers["Cache-Control"] = "no-store"
    return service.current_student(session)


@router.delete("/session", status_code=204)
async def logout(
    response: Response, session: str = Cookie("", alias=SESSION_COOKIE)
) -> None:
    service.end_session(session)
    response.delete_cookie(SESSION_COOKIE)
