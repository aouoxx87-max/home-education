import json
import re
import sqlite3
from dataclasses import fields

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute

from app.llm_module.llm_service import ModelError
from app.request_guard import same_origin
from app.upload_module.upload_service import UploadError, image_type

from . import question_service
from .question_model import ReviewEdit


class QuestionRoute(APIRoute):
    def get_route_handler(self):
        """在解析请求前校验来源，固定错误消息以免回显题目。"""
        handle = super().get_route_handler()

        async def respond(request: Request):
            """沿用上传接口的标记头和同源要求，隔离存储异常。"""
            if not same_origin(request) or (
                request.headers.getlist("x-xiaoxiao-request") != ["1"]
            ):
                return JSONResponse({"detail": "只允许同源请求"}, 403)
            try:
                return await handle(request)
            except question_service.ReviewMissing as exc:
                return JSONResponse({"detail": str(exc)}, 404)
            except (question_service.ReviewConflict, question_service.DrawingConflict) as exc:
                return JSONResponse({"detail": str(exc)}, 409)
            except ModelError as exc:
                detail = {
                    422: "未返回有效的安全配图，请调整提示词",
                    503: "绘图服务暂未配置",
                    504: "生成超时，模型可能仍在处理，请勿立即重发",
                }.get(exc.status_code, "配图生成失败，请稍后重试")
                return JSONResponse({"detail": detail}, exc.status_code)
            except sqlite3.Error:
                return JSONResponse({"detail": "题目存储失败，请稍后重试"}, 500)
            except (OSError, UploadError):
                return JSONResponse({"detail": "题目或原图暂不可用，请稍后重试"}, 500)

        return respond


router = APIRouter(prefix="/question", route_class=QuestionRoute)
MAX_ID = 2**63 - 1
EDIT_FIELDS = {field.name for field in fields(ReviewEdit)}


async def query_parameters(request: Request) -> tuple[int, bool]:
    """只接受唯一的十进制正整数 origin_id、可选 view=image 和空请求体。"""
    params = request.query_params
    raw = params.get("origin_id", "")
    image = params.get("view") == "image"
    if (
        len(params.multi_items()) != 1 + int(image)
        or not re.fullmatch(r"[1-9][0-9]{0,18}", raw)
        or int(raw) > MAX_ID
    ):
        raise HTTPException(400, "请提供唯一有效的原图编号和查询方式")
    async for chunk in request.stream():
        if chunk:
            raise HTTPException(400, "题目查询不接受请求体")
    return int(raw), image


@router.get("/query")
def query(params: tuple[int, bool] = Depends(query_parameters)):
    """返回审核字段，或按显式请求返回该题的 JPEG / PNG 原始字节。"""
    origin_id, image = params
    if not image:
        return JSONResponse(question_service.query_question(origin_id))
    data = question_service.original_image(origin_id)
    _, mime = image_type(data)
    return Response(
        data,
        media_type=mime,
        headers={"X-Content-Type-Options": "nosniff", "X-Origin-Id": str(origin_id)},
    )


async def read_payload(request: Request, names: set[str]) -> dict:
    """限制 UTF-8 JSON 的类型和总大小，拒绝额外查询参数。"""
    if request.query_params:
        raise HTTPException(400, "不接受查询参数")
    types = request.headers.getlist("content-type")
    if len(types) != 1 or types[0].partition(";")[0].strip().lower() != "application/json":
        raise HTTPException(415, "请提交 JSON")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > 2 * 1024 * 1024:
            raise HTTPException(413, "题目内容过长")
        body.extend(chunk)
    try:
        payload = json.loads(body.decode("utf-8"), object_pairs_hook=unique_fields)
        return parse_payload(payload, names)
    except (ValueError, RecursionError):
        raise HTTPException(400, "请提交有效的原图编号和完整文本") from None


def unique_fields(pairs: list[tuple[str, object]]) -> dict:
    """拒绝重复键，避免同一请求中的两个来源编号被静默覆盖。"""
    values = dict(pairs)
    if len(values) != len(pairs):
        raise ValueError
    return values


def parse_payload(payload: object, names: set[str]) -> dict:
    """严格校验来源及白名单内的全部文本，保留每个字符串的原文。"""
    if isinstance(payload, dict) and names == EDIT_FIELDS and "id" not in payload:
        raise HTTPException(400, "审核草稿缺少题目编号，请刷新后重新打开")
    if not isinstance(payload, dict) or payload.keys() != names:
        raise ValueError
    keys = names & {"id", "origin_id"}
    for name in keys:
        key = payload[name]
        if type(key) is not int or not 1 <= key <= MAX_ID:
            raise ValueError
    for name in names - keys:
        value = payload[name]
        if not isinstance(value, str):
            raise ValueError
        value.encode("utf-8")  # 拒绝 JSON 转义中未配对的代理码位。
    return payload


async def read_edit(request: Request) -> ReviewEdit:
    """只接收原有四项审核文本，规范化知识点后构造编辑实体。"""
    payload = await read_payload(request, EDIT_FIELDS)
    tags = (tag.strip() for tag in re.split("[,，]", payload["tags"]))
    payload["tags"] = ",".join(filter(None, tags))
    return ReviewEdit(**payload)


@router.post("/save")
def save(edit: ReviewEdit = Depends(read_edit)):
    """仅由显式保存触发，返回题目和原图编号。"""
    return JSONResponse(question_service.save_review(edit))


async def read_drawing(request: Request) -> tuple[int, str, str | None]:
    """拒绝纯空白提示词和非法版本头，保留用户输入的完整提示词。"""
    data = await read_payload(request, {"origin_id", "user_prompt"})
    if not data["user_prompt"].strip():
        raise HTTPException(400, "请填写用户提示词")
    versions = request.headers.getlist("if-match")
    if not versions:
        return data["origin_id"], data["user_prompt"], None
    if len(versions) != 1 or not re.fullmatch(r'"[0-9a-f]{64}"', versions[0]):
        raise HTTPException(400, "配图版本无效")
    return data["origin_id"], data["user_prompt"], versions[0][1:-1]


@router.post("/regenerate")
def regenerate(
    request: Request, drawing: tuple[int, str, str | None] = Depends(read_drawing)
):
    """仅在用户确认后按原图编号绘图，返回本次成功保存的配图与完整提示词。"""
    return JSONResponse(question_service.regenerate(*drawing, request.state.pictures))
