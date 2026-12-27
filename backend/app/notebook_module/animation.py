import json
import re
from xml.etree import ElementTree

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.llm_module.figure import SHAPES, safe_svg
from app.llm_module.lesson import generate_lesson
from app.llm_module.llm_service import ModelError, PictureService


class Step(BaseModel):
    """模型只可给出文本和既有素材引用，不能定义动画指令。"""

    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)
    title: str = Field(min_length=1, max_length=100)
    explanation: str = Field(min_length=1, max_length=2000)
    source_ref: str
    formula: str = Field(max_length=1000)
    highlights: list[str] = Field(max_length=8)


class Lesson(BaseModel):
    """限制单次生成的步骤和文本规模。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    steps: list[Step] = Field(min_length=1, max_length=64)


def build_steps(material: dict, pictures: PictureService) -> list[dict]:
    """为非空段落与可见图元建立稳定引用，仅发送当前已保存内容。"""
    sources = {}
    for field in ("question_text", "analysis", "answer_text"):
        text = material[field].replace("\r\n", "\n").replace("\r", "\n").strip()
        if text:
            for index, paragraph in enumerate(re.split(r"\n[ \t]*\n+", text)):
                sources[f"{field}:{index}"] = paragraph
    svg, refs = annotated_svg(material["svg"])
    payload = json.dumps({"sources": sources, "svg": svg}, ensure_ascii=False)
    result = generate_lesson(pictures, payload)
    return parse_steps(result, sources, refs)


def annotated_svg(value: str | None) -> tuple[str | None, set[str]]:
    """在安全图的临时副本按文档序标注图元，定义区与箭头不作为讲解目标。"""
    svg = safe_svg(value)
    refs = set()
    if svg is None:
        return None, refs
    root = ElementTree.fromstring(svg)
    stack = [root]
    while stack:
        element = stack.pop()
        tag = element.tag.split("}")[-1]
        if tag in ("defs", "marker"):
            continue
        if tag in SHAPES:
            ref = f"g:{len(refs) + 1}"
            refs.add(ref)
            element.set("data-ref", ref)
        stack.extend(reversed(element))
    return ElementTree.tostring(root, encoding="unicode"), refs


def parse_steps(raw: str, sources: dict[str, str], refs: set[str]) -> list[dict]:
    """严格验证结构及段落，忽略无依据的公式与高亮，绝不返回任意图形或代码。"""
    try:
        lesson = Lesson.model_validate_json(raw)
        for step in lesson.steps:
            source = sources[step.source_ref]
            if not step.title.strip() or not step.explanation.strip():
                raise ValueError
            if re.search(r"</?[a-zA-Z][^>]*>", step.title + step.explanation + step.formula):
                raise ValueError
            step.highlights = [
                ref for ref in step.highlights
                if ref in refs or (0 < len(ref) <= 100 and ref in source and not ref.startswith("g:"))
            ]
            if step.formula and not any(step.formula in text for text in sources.values()):
                step.formula = ""
        return lesson.model_dump()["steps"]
    except (ValidationError, ValueError, KeyError, RecursionError):
        raise ModelError(502, "讲解格式或引用无效，请重新生成") from None
