import json
import re

from app.llm_module.animation_svg import safe_animation
from app.llm_module.llm_service import ModelError, PictureService


def generate_animation(material: dict, pictures: PictureService) -> str:
    """仅序列化本题四项原值，提取单个协议外壳内的完整动画。"""
    if not (material["analysis"] or "").strip():
        raise ModelError(422, "请先在题目审核页补充解析")
    user_prompt = json.dumps(
        {
            "task": "请为上述题目制作 SVG 动画讲解。",
            "data": {
                "questionText": material["question_text"],
                "answerText": material["answer_text"],
                "analysis": material["analysis"],
                "figureSvg": material["svg"],
            },
        },
        ensure_ascii=False,
        separators=(",", ":"),
    )
    result = pictures.generate_animation(user_prompt)
    match = re.fullmatch(r"<svg_animation>(.*)</svg_animation>", result.strip(), re.DOTALL)
    svg = safe_animation(match[1].strip()) if match else None
    if svg is None:
        raise ModelError(502, "未取得完整、安全的 SVG 动画讲解，请手动重试")
    return svg
