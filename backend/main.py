import secrets
from pathlib import Path
from time import monotonic

from fastapi import Cookie, FastAPI, HTTPException, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

app = FastAPI(title="星芽学园")
SESSION_SECONDS = 12 * 60 * 60
sessions: dict[str, float] = {}


class Credentials(BaseModel):
    account: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128)


class Student(BaseModel):
    name: str
    grade: str


demo_student = Student(name="小星同学", grade="三年级")


@app.post("/api/session")
async def login(
    credentials: Credentials, response: Response, session: str = Cookie("")
) -> Student:
    verify_demo_account(credentials)
    token = start_session(session)
    response.set_cookie(
        key="session",
        value=token,
        max_age=SESSION_SECONDS,
        httponly=True,
        samesite="lax",
    )
    return demo_student


def verify_demo_account(credentials: Credentials) -> None:
    if credentials.account != "star" or credentials.password != "123456":
        raise HTTPException(status_code=401, detail="账号或密码不对，请再试一次")


def start_session(previous: str) -> str:
    now = monotonic()
    sessions.pop(previous, None)
    for expired in [key for key, expiry in sessions.items() if expiry <= now]:
        del sessions[expired]
    token = secrets.token_urlsafe(32)
    sessions[token] = now + SESSION_SECONDS
    return token


@app.get("/api/session")
async def current_student(
    response: Response, session: str = Cookie("")
) -> Student | None:
    response.headers["Cache-Control"] = "no-store"
    if sessions.get(session, 0) > monotonic():
        return demo_student
    return None


@app.delete("/api/session", status_code=204)
async def logout(response: Response, session: str = Cookie("")) -> None:
    sessions.pop(session, None)
    response.delete_cookie("session")


dist = Path(__file__).resolve().parents[1] / "frontend" / "dist"
if dist.is_dir():
    app.mount("/", StaticFiles(directory=dist, html=True), name="frontend")
