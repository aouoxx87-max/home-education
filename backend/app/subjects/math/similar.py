"""Allow-listed math IR in both directions; never send OCR prose, filenames or images."""

import http.client
import json
import os
import re
import sqlite3
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, BackgroundTasks, HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .learning import Id, current, public
from .papers import Owner
from .papers.bank import pack, snapshot
from .papers.storage import database

router = APIRouter()
MODEL = "ep-20260810212613-7jpn6"
ERRORS = {
    "key": "后端未配置 SEED_API_KEY，无法生成。",
    "timeout": "模型响应超时，请重试。",
    "rate": "请求过于频繁，请稍后重试。",
    "invalid": "三题未通过结构或数学复核，请重试。",
    "upstream": "方舟服务暂不可用，请稍后重试。",
    "interrupted": "服务重启中断了生成，可以重试。",
}


class Failure(Exception):
    pass


def safe_source(row):
    e = json.loads(row["editor"])
    if row["confirmed"] and (g := e.get("geometry")):
        return {"kind": "kite", "a": g["legA"], "b": g["legB"], "unit": g["unit"]}
    if row["confirmed"]:
        text = "".join(b.get("text", "") for b in e["blocks"])
        m = re.fullmatch(
            r"\s*(\d{1,4})\s*([+＋×*−-])\s*(\d{1,4})\s*=\s*(?:\[blank:[\w-]+\])?\s*",
            text,
        )
        if m:
            return {
                "kind": {
                    "+": "add",
                    "＋": "add",
                    "×": "mul",
                    "*": "mul",
                    "−": "sub",
                    "-": "sub",
                }[m[2]],
                "a": int(m[1]),
                "b": int(m[3]),
                "unit": "none",
            }
    raise HTTPException(
        422, "请先核对直角风筝的完整条件或两数加、减、乘算式；其他题型暂不发送至模型。"
    )


class Task(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    kind: Literal["kite", "add", "sub", "mul"]
    a: int = Field(gt=0, le=1000)
    b: int = Field(gt=0, le=1000)
    unit: Literal["mm", "cm", "dm", "m", "none"]
    answerUnit: Literal["mm²", "cm²", "dm²", "m²", "none"]
    blankId: Literal["answer"]
    # Structured solution: for a kite both intermediate AND final results are checked.
    steps: list[float] = Field(min_length=1, max_length=2)
    answer: float


class ModelBatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    questions: list[Task] = Field(min_length=3, max_length=3)


PROMPT = """你生成三道小学练习，以 JSON 对象 {"questions":[...]} 返回，不加解释。每题为结构化题干，不输出自然语言或代码。每题必须有且仅有 kind,a,b,unit,answerUnit,blankId,steps,answer。kind 与 unit 和给定原题相同，a,b 为新的正整数，每题数字组合不同且不能与原题相同（交换也不行）。blankId 固定 "answer"。kite 表示风筝由两个全等直角三角形组成，每块直角边分别是 a,b，问总面积。kite 的 answerUnit 为 unit 后接字符 ²，steps 数组依次是一个三角形的面积、总面积。add/sub/mul 表示两数加/减/乘，unit 和 answerUnit 都为 "none"，steps 仅含最终值。answer 是最终数值。所有数值字段用 JSON 数字。"""


def call_ark(source):
    key = os.environ.get("SEED_API_KEY")
    if not key:
        raise Failure("key")
    payload = {
        "model": MODEL,
        "messages": [
            {"role": "system", "content": PROMPT},
            {"role": "user", "content": pack(source)},
        ],
        "response_format": {"type": "json_object"},
    }
    conn = http.client.HTTPSConnection("ark.cn-beijing.volces.com", timeout=65)
    try:
        conn.request(
            "POST",
            "/api/v3/chat/completions",
            pack(payload).encode(),
            {"Authorization": "Bearer " + key, "Content-Type": "application/json"},
        )
        response = conn.getresponse()
        raw = response.read(128001)
        if response.status == 429:
            raise Failure("rate")
        if response.status != 200:
            raise Failure("upstream")
        if len(raw) > 128000:
            raise Failure("invalid")
        return json.loads(raw)["choices"][0]["message"]["content"]
    except TimeoutError:
        raise Failure("timeout") from None
    except (OSError, http.client.HTTPException):
        raise Failure("upstream") from None
    finally:
        conn.close()


def validate(source, content):
    batch = ModelBatch.model_validate_json(content)
    seen = {tuple(sorted((source["a"], source["b"])))}
    result = []
    for q in batch.questions:
        key = tuple(sorted((q.a, q.b)))
        if key in seen or (q.kind, q.unit) != (source["kind"], source["unit"]):
            raise Failure("invalid")
        seen.add(key)
        a, b = q.a, q.b
        if q.kind == "kite":
            steps = [a * b / 2, a * b]
            unit = q.unit + "²"
            text = f"一个风筝由两个全等的直角三角形组成。每个三角形的两条直角边分别长 {a} {q.unit} 和 {b} {q.unit}。风筝的总面积是 [blank:answer] {unit}。"
            explanation = (
                f"每块面积 {a} × {b} ÷ 2 = {steps[0]:g}，两块共 {steps[1]} {unit}。"
            )
        else:
            op, value = {"add": ("+", a + b), "sub": ("−", a - b), "mul": ("×", a * b)}[
                q.kind
            ]
            steps = [value]
            unit = "none"
            text = f"${a} {op} {b} =$ [blank:answer]"
            explanation = f"{a} {op} {b} = {value}"
        if q.steps != steps or q.answer != steps[-1] or q.answerUnit != unit:
            raise Failure("invalid")
        result.append(
            {
                "number": str(len(result) + 1),
                "category": "填空题",
                "topic": "组合图形" if q.kind == "kite" else "数的运算",
                "blocks": [{"kind": "text", "text": text, "uncertain": []}],
                "answers": {"answer": str(steps[-1])},
                "explanation": explanation,
            }
        )
    return result


def generate(owner, bid, source):
    try:
        questions = validate(source, call_ark(source))
        with database() as db:
            db.execute("BEGIN IMMEDIATE")
            if not db.execute(
                "UPDATE generation_batches SET status='ready' WHERE id=? AND library=? AND status='running'",
                (bid, owner),
            ).rowcount:
                return
            for i, q in enumerate(questions, 1):
                qid = uuid4().hex
                db.execute(
                    "INSERT INTO bank_questions(id,library,batch,ordinal) VALUES(?,?,?,?)",
                    (qid, owner, bid, i),
                )
                snapshot(db, None, qid, 0, True, q)
        return
    except Failure as exc:
        code = str(exc)
    except (ValueError, KeyError, TypeError, IndexError, ValidationError):
        code = "invalid"
    except (sqlite3.Error, OSError):
        code = "upstream"
    with database() as db:
        db.execute(
            "UPDATE generation_batches SET status='failed',error=? WHERE id=? AND library=? AND status='running'",
            (code, bid, owner),
        )


class GenerateRequest(BaseModel):
    versionId: Id
    requestId: Annotated[str, Field(min_length=1, max_length=80)]


@router.post("/questions/{qid}/similar", status_code=202)
def start(owner: Owner, qid: Id, body: GenerateRequest, tasks: BackgroundTasks):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        row = current(db, owner, qid, body.versionId)
        if row["batch"]:
            raise HTTPException(422, "请从原题生成练习")
        prior = db.execute(
            "SELECT b.* FROM generation_requests r JOIN generation_batches b ON b.id=r.batch_id AND b.library=r.library WHERE r.library=? AND r.request_id=?",
            (owner, body.requestId),
        ).fetchone()
        if prior and prior["version_id"] != body.versionId:
            raise HTTPException(409, "请求标识已使用")
        active = (
            prior
            or db.execute(
                "SELECT * FROM generation_batches WHERE library=? AND version_id=? AND status IN ('running','ready')",
                (owner, body.versionId),
            ).fetchone()
        )
        if active:
            db.execute(
                "INSERT OR IGNORE INTO generation_requests VALUES(?,?,?)",
                (owner, body.requestId, active["id"]),
            )
            return {"batchId": active["id"]}
        source = safe_source(row)
        bid = uuid4().hex
        db.execute(
            "INSERT INTO generation_batches(id,library,version_id,request_id,model,status) VALUES(?,?,?,?,?,'running')",
            (bid, owner, body.versionId, body.requestId, MODEL),
        )
        db.execute(
            "INSERT INTO generation_requests VALUES(?,?,?)",
            (owner, body.requestId, bid),
        )
    tasks.add_task(generate, owner, bid, source)
    return {"batchId": bid}


@router.get("/similar/{bid}")
def batch(owner: Owner, bid: Id):
    with database() as db:
        r = db.execute(
            "SELECT * FROM generation_batches WHERE id=? AND library=?", (bid, owner)
        ).fetchone()
        if not r:
            raise HTTPException(404, "没有找到本批练习")
        return {
            "status": r["status"],
            "code": r["error"],
            "message": ERRORS.get(r["error"], ""),
            "items": [
                public(current(db, owner, q[0]))
                for q in db.execute(
                    "SELECT id FROM bank_questions WHERE batch=? AND library=? ORDER BY ordinal",
                    (bid, owner),
                )
            ],
        }
