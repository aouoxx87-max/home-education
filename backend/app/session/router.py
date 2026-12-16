from fastapi import APIRouter, Cookie, Response

from app.session import service
from app.session.schemas import Credentials, Student

router = APIRouter(tags=["会话"])


@router.post("/session")
async def login(
    credentials: Credentials, response: Response, session: str = Cookie("")
) -> Student:
    token = service.start_session(credentials, session)
    response.set_cookie(
        key="session",
        value=token,
        max_age=service.SESSION_SECONDS,
        httponly=True,
        samesite="lax",
    )
    return service.demo_student


@router.get("/session")
async def current_student(
    response: Response, session: str = Cookie("")
) -> Student | None:
    response.headers["Cache-Control"] = "no-store"
    return service.current_student(session)


@router.delete("/session", status_code=204)
async def logout(response: Response, session: str = Cookie("")) -> None:
    service.end_session(session)
    response.delete_cookie("session")
