import base64
import logging
import os
from contextlib import ExitStack
from pathlib import Path
from threading import Lock

from openai import APITimeoutError, DefaultHttpxClient, OpenAI, OpenAIError

from .system_prompt import system_prompt
from .upload_service import UploadError

IMAGE_PATH = Path("/Users/bytedance/Desktop/应用题.png")
QUESTION = "根据图片，表格中列出了多少颗行星，地球位于哪一行？"

# SDK 的调试日志会包含完整的请求体和图片。
logging.getLogger("openai._base_client").setLevel(logging.WARNING)


class PictureRecognizer:
    def __init__(self) -> None:
        """每个应用生命周期独立持有客户端，启动时不读取密钥。"""
        self.client: OpenAI | None = None
        self._lock = Lock()

    def identify_picture(self) -> str:
        """识别当前图片，将 SDK 初始化和调用异常转为脱敏错误。"""
        try:
            client, url = self.prepare_request()
            return request_text(client, url)
        except (APITimeoutError, TimeoutError):
            raise UploadError(504, "识别服务响应超时") from None
        except (
            OpenAIError,
            OSError,
            RuntimeError,
            ValueError,
            AttributeError,
            TypeError,
        ):
            raise UploadError(502, "识别服务请求失败") from None

    def prepare_request(self) -> tuple[OpenAI, str]:
        """首次按密钥、图片、客户端的顺序初始化，后续只重读图片。"""
        with self._lock:
            if self.client is None:
                key = api_key()
                url = image_url()
                self.client = create_client(key)
                return self.client, url
        return self.client, image_url()

    def close(self) -> None:
        """应用停止接收请求后释放已创建的连接池。"""
        if self.client is not None:
            self.client.close()


def api_key() -> str:
    """从进程环境中取得非空的识别服务密钥。"""
    key = os.getenv("SEED_API_KEY")
    if not key or not key.strip():
        raise UploadError(503, "未配置识别服务密钥")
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
            timeout=60.0,
            http_client=transport,
        )
        cleanup.pop_all()
        return client


def image_url() -> str:
    """读取固定 PNG 并编码为模型所需的数据 URL。"""
    try:
        data = IMAGE_PATH.read_bytes()
    except OSError:
        raise UploadError(500, "无法读取待识别图片") from None
    if not data:
        raise UploadError(500, "待识别图片为空")
    encoded = base64.b64encode(data).decode("utf-8")
    return f"data:image/png;base64,{encoded}"


def request_text(client: OpenAI, url: str) -> str:
    """发起一次识别请求，检查完成状态并保留响应原文。"""
    response = client.responses.create(
        model="ep-20260810212613-7jpn6",
        input=[
            {"role": "system", "content": system_prompt},
            {
                "role": "user",
                "content": [
                    {"type": "input_image", "image_url": url},
                    {"type": "input_text", "text": QUESTION},
                ],
            },
        ],
    )
    text = getattr(response, "output_text", None)
    if getattr(response, "status", None) not in (None, "completed"):
        raise UploadError(502, "识别服务未完成请求")
    if not isinstance(text, str) or not text.strip():
        raise UploadError(502, "识别服务未返回有效文本")
    return text
