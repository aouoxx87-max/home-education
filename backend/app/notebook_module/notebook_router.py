import json
import re
import sqlite3

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import ValidationError

from app.llm_module.llm_service import ModelError
from app.question_module.question_router import unique_fields
from app.request_guard import same_origin

from . import notebook_service
from .notebook_model import ListQuery, QuestionKey, RecordEdit, ReviewChange, StemEdit


class NotebookRoute(APIRoute):
    def get_route_handler(self):
        """在读取参数和正文前应用同源保护，避免错误回显题目内容。"""
        handle = super().get_route_handler()

        async def respond(request: Request):
            """统一处理错题本请求边界、状态冲突和存储异常。"""
            if not same_origin(request) or request.headers.getlist("x-xiaoxiao-request") != ["1"]:
                return JSONResponse({"detail": "只允许同源请求"}, 403)
            try:
                return await handle(request)
            except notebook_service.MissingQuestion:
                return JSONResponse({"detail": "题目不存在"}, 404)
            except notebook_service.ReviewConflict as exc:
                return JSONResponse({"detail": "复习状态已变化", **exc.args[0]}, 409)
            except notebook_service.ContentConflict:
                return JSONResponse({"detail": "题目内容已变化，请核对后再操作"}, 409)
            except ModelError as exc:
                return JSONResponse({"detail": exc.detail}, exc.status_code)
            except sqlite3.Error:
                return JSONResponse({"detail": "错题本暂不可用，请稍后重试"}, 500)

        return respond


router = APIRouter(prefix="/notebook", route_class=NotebookRoute)


async def read_query(request: Request) -> ListQuery:
    """拒绝重复参数、额外字段、非法范围及 GET 正文。"""
    params = request.query_params
    if len(params.multi_items()) != len(params) or (params and request.url.path.endswith("/overview")):
        raise HTTPException(400, "请检查查询参数")
    async for chunk in request.stream():
        if chunk:
            raise HTTPException(400, "查询不接受请求体")
    try:
        return ListQuery.model_validate(dict(params))
    except ValidationError:
        raise HTTPException(400, "请检查查询参数") from None


async def read_body(request: Request, model: type[QuestionKey], limit: int):
    """限定 JSON 类型、体积及字段，拒绝重复键和非法 Unicode。"""
    if request.query_params:
        raise HTTPException(400, "不接受查询参数")
    types = request.headers.getlist("content-type")
    if len(types) != 1 or types[0].partition(";")[0].strip().lower() != "application/json":
        raise HTTPException(415, "请提交 JSON")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > limit:
            raise HTTPException(413, "请求内容过长")
        body.extend(chunk)
    try:
        payload = json.loads(body.decode("utf-8"), object_pairs_hook=unique_fields)
        if model is ReviewChange and isinstance(payload, dict) and "review_revision" not in payload:
            raise HTTPException(400, "缺少复习版本，请刷新并重新打开页面")
        value = model.model_validate(payload)
        for field in payload.values():
            if isinstance(field, str):
                field.encode("utf-8")
        return value
    except (ValueError, RecursionError):
        raise HTTPException(400, "请检查题目编号及请求字段") from None


async def read_change(request: Request) -> ReviewChange:
    """只接收合法且不同的前后复习状态。"""
    change = await read_body(request, ReviewChange, 1024)
    if change.from_status == change.to_status:
        raise HTTPException(400, "复习状态未变化")
    return change


@router.get("/overview", dependencies=[Depends(read_query)])
def overview():
    """查询全局与各科进度、跨科最近收录。"""
    return JSONResponse(notebook_service.overview())


@router.get("/list")
def question_page(query: ListQuery = Depends(read_query)):
    """查询学科或跨科的题卡、标签选项、页签计数与匹配总量。"""
    return JSONResponse(notebook_service.question_page(query))


@router.post("/review")
def review(change: ReviewChange = Depends(read_change)):
    """在用户所见状态仍有效时更新复习进度。"""
    return JSONResponse(notebook_service.review(change))


async def read_question_id(request: Request) -> int:
    """只接受唯一的题目主键，拒绝非空正文和超出 SQLite 范围的编号。"""
    params = request.query_params
    raw = params.get("id", "")
    if (
        len(params.multi_items()) != 1
        or not re.fullmatch(r"[1-9][0-9]{0,18}", raw)
        or int(raw) > 2**63 - 1
    ):
        raise HTTPException(400, "请提供唯一有效的题目编号")
    async for chunk in request.stream():
        if chunk:
            raise HTTPException(400, "删除题目不接受请求体")
    return int(raw)


@router.delete("/delete", status_code=204)
def delete_question(question_id: int = Depends(read_question_id)):
    """删除指定题目，保留来源原图，事务提交后返回空回执。"""
    notebook_service.delete_question(question_id)
    return Response(status_code=204)


def read_version(request: Request) -> str:
    """只接受唯一带双引号的内容版本，拒绝通配符。"""
    versions = request.headers.getlist("if-match")
    if len(versions) != 1 or not re.fullmatch(r'"[0-9a-f]{64}"', versions[0]):
        raise HTTPException(400, "请提供有效的题目内容版本")
    return versions[0][1:-1]


async def read_stem(request: Request) -> StemEdit:
    """按原文接收非空白题干。"""
    edit = await read_body(request, StemEdit, 2 * 1024 * 1024)
    if not edit.question_text.strip():
        raise HTTPException(400, "题干不能为空")
    return edit


async def read_record(request: Request) -> RecordEdit:
    """接收可清空的个人多行记录。"""
    return await read_body(request, RecordEdit, 2 * 1024 * 1024)


async def read_animation(request: Request) -> QuestionKey:
    """生成请求仅接收题目 ID，素材从已保存内容读取。"""
    return await read_body(request, QuestionKey, 1024)


@router.post("/stem")
def stem(edit: StemEdit = Depends(read_stem), version: str = Depends(read_version)):
    """核对版本后只保存题干，返回新版本。"""
    return JSONResponse(notebook_service.save_stem(edit, version))


@router.post("/record")
def record(edit: RecordEdit = Depends(read_record)):
    """独立保存错题记录。"""
    return JSONResponse(notebook_service.save_record(edit))


@router.post("/animation")
def animation(
    request: Request, key: QuestionKey = Depends(read_animation), version: str = Depends(read_version)
):
    """复用或生成并保存当前版本的 SVG 动画讲解。"""
    return JSONResponse(notebook_service.animation(key.id, version, request.state.pictures))
