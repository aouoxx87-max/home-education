import hashlib
import secrets
from time import monotonic

from fastapi import HTTPException

from app.session.schemas import Credentials, Student

SESSION_SECONDS = 12 * 60 * 60
sessions: dict[str, tuple[float, str]] = {}
demo_student = Student(name="小星同学", grade="三年级")


def start_session(credentials: Credentials, previous: str, library: str) -> str:
    verify_demo_account(credentials)
    end_session(previous)
    now = monotonic()
    for expired in [key for key, (expiry, _) in sessions.items() if expiry <= now]:
        del sessions[expired]
    token = secrets.token_urlsafe(32)
    sessions[token] = (
        now + SESSION_SECONDS,
        hashlib.sha256(library.encode()).hexdigest(),
    )
    return token


def verify_demo_account(credentials: Credentials) -> None:
    if credentials.account != "star" or credentials.password != "123456":
        raise HTTPException(status_code=401, detail="账号或密码不对，请再试一次")


def current_student(token: str) -> Student | None:
    if sessions.get(token, (0, ""))[0] > monotonic():
        return demo_student
    return None


def end_session(token: str) -> None:
    sessions.pop(token, None)
