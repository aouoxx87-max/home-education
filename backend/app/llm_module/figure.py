import logging
import re
from xml.etree import ElementTree

from . import picture_system_prompt
from .llm_service import QUESTION, PictureService, data_url

logger = logging.getLogger(__name__)

SVG_NAMESPACE = "{http://www.w3.org/2000/svg}"
SHAPES = {"line", "polyline", "polygon", "rect", "circle", "ellipse", "path", "text"}
ELEMENTS = SHAPES | {"g", "defs", "marker", "tspan"}
ATTRIBUTES = frozenset(
    """id viewBox width height preserveAspectRatio x y x1 y1 x2 y2 dx dy
    cx cy r rx ry d points transform opacity stroke stroke-width stroke-opacity
    stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit
    fill fill-opacity fill-rule color vector-effect font-family font-size font-style
    font-weight text-anchor dominant-baseline alignment-baseline baseline-shift
    textLength lengthAdjust letter-spacing rotate markerWidth markerHeight markerUnits
    refX refY orient overflow marker-start marker-mid marker-end""".split()
)


def extract_figure(result: str) -> str | None:
    """从元素说明后的裸图或旧标签回执中提取单个静态 SVG 原文。"""
    if "<has_figure>" in result:
        # 旧回执明确无图时不能回退到裸图解析。
        from app.question_module.question_service import extract_tag

        if result.count("<has_figure>") != 1 or extract_tag(result, "has_figure") != "true":
            logger.warning("upload_figure skipped=no_figure")
            return None
        svg = extract_tag(result, "figure_svg")
        if result.count("<figure_svg>") != 1 or result.count("</figure_svg>") != 1:
            logger.warning("upload_figure skipped=invalid_envelope")
            return None
    else:
        # 仅丢弃前置文字，保留从首个根标签到末尾的全部内容交给 XML 筛选。
        outline, opening, drawing = result.rstrip().partition("<svg")
        if "<" in outline or "\x00" in outline:
            logger.warning("upload_figure skipped=invalid_envelope")
            return None
        svg = opening + drawing
    if not svg or result.count("<svg") != 1:
        logger.warning("upload_figure skipped=invalid_envelope")
        return None
    reason = svg_error(svg)
    if reason:
        logger.warning("upload_figure skipped=%s", reason)
        return None
    return svg


def svg_error(svg: str) -> str | None:
    """筛选单个裸 SVG，返回固定拒绝原因，不依赖绘图回执或记录原文。"""
    if not svg.startswith("<svg") or not svg.endswith("</svg>"):
        return "invalid_envelope"
    # 在解析前拒绝 DTD、实体声明和处理指令，避免展开或解析外部引用。
    if any(token in svg for token in ("<!DOCTYPE", "<!ENTITY", "<![CDATA[", "<?", "\x00")):
        return "unsafe_xml"
    try:
        root = ElementTree.fromstring(svg)
    except (ElementTree.ParseError, UnicodeError):
        return "malformed_svg"
    return None if safe_drawing(root) else "unsupported_svg"


def safe_drawing(root: ElementTree.Element) -> bool:
    """只接受绘图协议中的静态图元和文本，拒绝脚本、外来命名空间和空图。"""
    if root.tag not in ("svg", SVG_NAMESPACE + "svg"):
        return False
    namespace = root.tag.removesuffix("svg")
    drawn = False
    stack = [(root, False)]
    while stack:
        node, definition = stack.pop()
        tag = node.tag.removeprefix(namespace)
        if not node.tag.startswith(namespace) or (node is not root and tag not in ELEMENTS):
            return False
        if not all(safe_attribute(key, value) for key, value in node.items()):
            return False
        definition = definition or tag in ("defs", "marker")
        if not definition and tag in SHAPES:
            drawn = True
        stack.extend((child, definition) for child in node)
    return drawn


def safe_attribute(name: str, value: str) -> bool:
    """限制静态属性，资源引用只允许箭头标记指向本图的片段编号。"""
    if name not in ATTRIBUTES:
        return False
    if name.startswith("marker-"):
        return bool(re.fullmatch(r"none|url\(\s*#[\w.-]+\s*\)", value.strip()))
    # 属性值已由 XML 解码，禁止 CSS 转义、注释和 URL。
    return not re.search(r"url\s*\(|\\|/\*|@|:", value, re.IGNORECASE)


def drawing_prompt(question_text: str) -> str:
    """用按卡绘图的原始模板构造完整提示词，供首次绘图和历史默认值共用。"""
    return f"{QUESTION}题目详细内容为：{question_text}"


def draw_upload(
    pictures: PictureService, image: bytes, mime: str, user_prompt: str
) -> str | None:
    """沿用绘图系统提示词和共享客户端，将指定原图与完整提示词原样发送一次。"""
    result = pictures._run(
        "generate",
        picture_system_prompt.system_prompt,
        user_prompt,
        lambda: data_url(image, mime),
    )
    return extract_figure(result)
