import base64
import logging
import os
from collections.abc import Callable
from contextlib import ExitStack
from pathlib import Path
from threading import Lock
from time import monotonic
from typing import Literal

import httpx
from openai import (
    APIStatusError,
    APITimeoutError,
    DefaultHttpxClient,
    OpenAI,
    OpenAIError,
)

from . import multi_system_prompt, picture_system_prompt, question_system_prompt, video_system_prompt

IMAGE_PATH = Path("/Users/bytedance/Desktop/应用题.png")
QUESTION = "请按系统规则处理输入材料。"
logger = logging.getLogger(__name__)

# SDK 的调试日志会包含完整的请求体和图片。
logging.getLogger("openai._base_client").setLevel(logging.WARNING)


class ModelError(Exception):
    def __init__(self, status_code: int, detail: str):
        """只向接口层传递可公开的状态码与错误信息。"""
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


class PictureService:
    def __init__(self) -> None:
        """每个应用生命周期独立持有客户端，启动时不读取密钥。"""
        self.client: OpenAI | None = None
        self._lock = Lock()

    def identify_picture(self) -> str:
        """按原试题提示词识别固定图片。"""
        return self._run(
            "identify", question_system_prompt.system_prompt, QUESTION, image_url
        )

    def identify_upload(
        self, data: bytes, mime: str, *, before_send: Callable[[], None] | None = None
    ) -> str:
        """识别指定原图，只返回完整的模型原文。"""
        return self._run(
            "identify",
            question_system_prompt.system_prompt,
            QUESTION,
            lambda: data_url(data, mime), before_send=before_send,
        )

    def split_upload(self, data: bytes, mime: str) -> str:
        """仅将当前多题原图和固定分题指令交给共享客户端一次。"""
        return self._run(
            "split",
            multi_system_prompt.system_prompt,
            "请按系统规则找出图片中的每一道题及其位置，只输出 JSON。",
            lambda: data_url(data, mime),
        )

    def generate_picture(
        self, data: str, *, upload: tuple[bytes, str] | None = None
    ) -> str:
        """按卡绘图仅使用指定原图，独立绘图接口仍使用固定图片。"""
        return self._run(
            "generate",
            picture_system_prompt.system_prompt,
            f"{QUESTION} 题目详细内容为：{data}",
            image_url if upload is None else lambda: data_url(*upload),
        )

    def generate_animation(self, user_prompt: str) -> str:
        """仅向共享客户端传入动画提示词原文和本题 JSON，不构造图片输入。"""
        return self._run("animation", video_system_prompt.system_prompt, user_prompt)

    def _run(
        self,
        operation: Literal["split", "identify", "generate", "animation"],
        system_prompt: str,
        instruction: str,
        source: Callable[[], str] | None = None,
        *, before_send: Callable[[], None] | None = None,
    ) -> str:
        """执行一次模型请求，诊断记录仅含操作、超时阶段或上游状态以及耗时。"""
        started = monotonic()
        try:
            client, url = self.prepare_request(source)
            return request_text(client, url, system_prompt, instruction, before_send=before_send)
        except (APITimeoutError, httpx.TimeoutException, TimeoutError) as exc:
            logger.warning(
                "model_request operation=%s timeout_phase=%s elapsed_ms=%d",
                operation,
                timeout_phase(exc),
                (monotonic() - started) * 1000,
            )
            raise ModelError(504, "识别服务响应超时") from None
        except APIStatusError as exc:
            logger.warning(
                "model_request operation=%s upstream_status=%d elapsed_ms=%d",
                operation,
                exc.status_code,
                (monotonic() - started) * 1000,
            )
            raise ModelError(502, "识别服务请求失败") from None
        except (
            OpenAIError,
            httpx.HTTPError,
            OSError,
            RuntimeError,
            ValueError,
            AttributeError,
            TypeError,
        ):
            raise ModelError(502, "识别服务请求失败") from None

    def prepare_request(self, source: Callable[[], str] | None) -> tuple[OpenAI, str | None]:
        """首次按密钥、输入、客户端的顺序初始化，纯文本请求的图片地址为空。"""
        with self._lock:
            if self.client is None:
                key = api_key()
                url = source() if source else None
                self.client = create_client(key)
                return self.client, url
        return self.client, source() if source else None

    def close(self) -> None:
        """应用停止接收请求后释放已创建的连接池。"""
        if self.client is not None:
            self.client.close()


def timeout_phase(exc: APITimeoutError | httpx.TimeoutException | TimeoutError) -> str:
    """从 SDK 保留的 HTTPX 异常原因识别阶段，缺乏证据时不推断为读取超时。"""
    if not isinstance(exc, APITimeoutError):
        return "unknown"
    return {
        httpx.ConnectTimeout: "connect",
        httpx.ReadTimeout: "read",
        httpx.WriteTimeout: "write",
        httpx.PoolTimeout: "pool",
    }.get(type(exc.__cause__), "sdk_unknown")


def api_key() -> str:
    """从进程环境中取得非空的识别服务密钥。"""
    key = os.getenv("SEED_API_KEY")
    if not key or not key.strip():
        raise ModelError(503, "未配置识别服务密钥")
    return key


def create_client(key: str) -> OpenAI:
    """创建可复用的方舟客户端，仅在 SDK 构造成功后移交连接池。"""
    with ExitStack() as cleanup:
        transport = DefaultHttpxClient(follow_redirects=False)
        cleanup.callback(transport.close)
        client = OpenAI(
            api_key=key,
            base_url="https://ark.cn-beijing.volces.com/api/v3",
            max_retries=0,
            timeout=300.0,
            http_client=transport,
        )
        cleanup.pop_all()
        return client


def image_url() -> str:
    """读取固定 PNG 并编码为模型所需的数据 URL。"""
    try:
        data = IMAGE_PATH.read_bytes()
    except OSError:
        raise ModelError(500, "无法读取待识别图片") from None
    if not data:
        raise ModelError(500, "待识别图片为空")
    return data_url(data, "image/png")


def data_url(data: bytes, mime: str) -> str:
    """以原始文件字节和实际类型构造模型图片输入。"""
    encoded = base64.b64encode(data).decode("utf-8")
    return f"data:{mime};base64,{encoded}"


def request_text(
    client: OpenAI, url: str | None, system_prompt: str, instruction: str,
    *, before_send: Callable[[], None] | None = None,
) -> str:
    """单次请求仅在有图片时附带图片输入，检查完成状态并保留响应原文。"""
    messages = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": instruction if url is None else [
            {"type": "input_image", "image_url": url},
            {"type": "input_text", "text": instruction},
        ]},
    ]
    if before_send is not None:
        before_send()
    response = client.responses.create(model="ep-20260810212613-7jpn6", input=messages)
    text = getattr(response, "output_text", None)
    if getattr(response, "status", None) not in (None, "completed"):
        raise ModelError(502, "识别服务未完成请求")
    if not isinstance(text, str) or not text.strip():
        raise ModelError(502, "识别服务未返回有效文本")
    return text
