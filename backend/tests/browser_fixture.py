"""仅在无密钥的 E2E 测试进程装配模拟方舟响应；生产模块不引用本文件。"""

import os
from pathlib import Path

from app.main import app  # noqa: F401
from app.subjects.math.papers import vision


def fake(page, mode):
    if mode == "page" and page.size == (1050, 1100):
        # 只回放仓库中的合成整页；没有外部连接，也不包含模型原始响应。
        replay = Path(__file__).parent / "fixtures" / "numbered-synthetic.json"
        return vision.parse(replay.read_text(), mode)
    if page.getextrema() == ((255, 255),) * 3:
        raise vision.Fault("upstream_503", "模拟：方舟暂不可用")
    n = 1 if mode == "single" else 4 if page.width == 1150 else 3
    qs = []
    for i in range(n):
        top = i / n
        bottom = (i + 1) / n
        blocks = [
            {
                "kind": "text" if n == 4 or i else "formula",
                "text": "合成题干" if i != 1 else "选择结果",
                "uncertain": [],
            }
        ]
        if i == 1 and n == 3:
            blocks.extend(
                {"kind": "option", "text": s, "uncertain": []}
                for s in ("A. 20", "B. 30", "C. 40")
            )
        if i == 2 or (i == 0 and n == 4):
            blocks.append(
                {
                    "kind": "figure",
                    "box": [0.1, top + 0.01, 0.6, bottom - 0.01],
                    "file": "",
                }
            )
        qs.append(
            {
                "source": "ark",
                "number": str(i + 1),
                "category": "其他",
                "box": [0.0, top, 1.0, bottom],
                "blocks": blocks,
                "warnings": [],
            }
        )
    return qs, []


if os.environ.get("SEED_API_KEY"):
    raise RuntimeError("模拟 E2E 禁止持有服务密钥")
vision.transcribe = fake
