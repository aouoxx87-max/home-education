from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, PlainTextResponse
from fastapi.routing import APIRoute

from app.request_guard import same_origin

from .llm_service import ModelError, PictureService

GENERATE_PATH = "/picture/generate"


class ModelRoute(APIRoute):
    def get_route_handler(self):
        """在 FastAPI 提取参数前执行模型接口的访问和请求形状检查。"""
        handle = super().get_route_handler()
        requires_data = self.path == GENERATE_PATH

        async def respond(request: Request):
            """校验后调用模型端点，仅向调用方返回公开错误。"""
            try:
                await validate_request(request, requires_data)
                response = await handle(request)
            except ModelError as exc:
                response = JSONResponse({"detail": exc.detail}, exc.status_code)
            response.headers["X-Content-Type-Options"] = "nosniff"
            return response

        return respond


router = APIRouter(route_class=ModelRoute)


@router.get("/picture/identifucation", response_class=PlainTextResponse)
def identify_picture(request: Request) -> str:
    """在 FastAPI 同步端点线程池中识别，原样返回模型文本。"""
    pictures: PictureService = request.state.pictures
    return pictures.identify_picture()


@router.get(GENERATE_PATH, response_class=PlainTextResponse)
def generate_picture(request: Request, data: str) -> str:
    """将原始题目传入绘图服务，结果作为纯文本返回。"""
    pictures: PictureService = request.state.pictures
    return pictures.generate_picture(data)


async def validate_request(request: Request, requires_data: bool) -> None:
    """识别不接受参数，生成只接受单个非空白 data，两者均拒绝非空请求体。"""
    if not same_origin(request) or not direct_request(request):
        raise ModelError(403, "只允许同源直接请求")
    if requires_data:
        params = request.query_params
        if len(params.multi_items()) != 1 or not params.get("data", "").strip():
            raise ModelError(400, "仅接受一个非空白的 data 参数")
    elif request.scope["query_string"]:
        raise ModelError(400, "识别请求不接受查询参数")
    async for chunk in request.stream():
        if chunk:
            raise ModelError(400, "模型请求不接受请求体")


def direct_request(request: Request) -> bool:
    """允许不带浏览器元数据的本机客户端，拒绝重复或不安全的加载提示。"""
    headers = request.headers
    hints = ("sec-purpose", "purpose", "x-purpose", "x-moz", "x-middleware-prefetch")
    return (
        not any(name in headers for name in hints)
        and "sec-fetch-user" not in headers
        and len(headers.getlist("referer")) <= 1
        and len(headers.getlist("sec-fetch-site")) <= 1
        and headers.getlist("sec-fetch-mode") in ([], ["cors"], ["same-origin"])
        and headers.getlist("sec-fetch-dest") in ([], ["empty"])
    )
