import base64
import logging
import os
from pathlib import Path

from openai import APITimeoutError, DefaultHttpxClient, OpenAI, OpenAIError

from .identification_system_prompt import system_prompt
from .upload_service import UploadError

IMAGE_PATH = Path("/Users/bytedance/Desktop/应用题.png")
QUESTION = "根据图片，表格中列出了多少颗行星，地球位于哪一行？"

# SDK 的调试日志会包含完整的请求体和图片。
logging.getLogger("openai._base_client").setLevel(logging.WARNING)


def identify_picture() -> str:
    key = os.getenv("SEED_API_KEY")
    if not key or not key.strip():
        raise UploadError(503, "未配置识别服务密钥")
    return request_text(key, image_url())


def image_url() -> str:
    try:
        data = IMAGE_PATH.read_bytes()
    except OSError:
        raise UploadError(500, "无法读取待识别图片") from None
    if not data:
        raise UploadError(500, "待识别图片为空")
    encoded = base64.b64encode(data).decode("utf-8")
    return f"data:image/png;base64,{encoded}"


def request_text(key: str, url: str) -> str:
    try:
        with OpenAI(
            api_key=key,
            base_url="https://ark.cn-beijing.volces.com/api/v3",
            max_retries=0,
            timeout=60.0,
            http_client=DefaultHttpxClient(follow_redirects=False),
        ) as client:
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
    except (APITimeoutError, TimeoutError):
        raise UploadError(504, "识别服务响应超时") from None
    except (OpenAIError, OSError, RuntimeError, ValueError, AttributeError, TypeError):
        raise UploadError(502, "识别服务请求失败") from None
    if getattr(response, "status", None) not in (None, "completed"):
        raise UploadError(502, "识别服务未完成请求")
    if not isinstance(text, str) or not text.strip():
        raise UploadError(502, "识别服务未返回有效文本")
    return text
