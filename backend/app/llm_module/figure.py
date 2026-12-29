import logging
import re
from collections.abc import Callable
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
    """只在模型入口移除前置元素说明或旧回执外壳。"""
    outline, opening, body = result.strip().partition("<")
    candidate = opening + body
    if candidate.startswith("<has_figure>"):
        # 旧回执明确无图时，不能改从正文中寻找 SVG。
        match = re.fullmatch(
            r"<has_figure>\s*true\s*</has_figure>\s*"
            r"(?:<figure_outline>[^<]*</figure_outline>\s*)?"
            r"<figure_svg>(.*)</figure_svg>",
            candidate,
            re.DOTALL,
        )
        candidate = match[1] if match else None
    svg = None if "\x00" in outline else safe_svg(candidate)
    if svg is None:
        logger.warning("upload_figure skipped=missing_or_invalid_svg")
    return svg


def safe_svg(value: object) -> str | None:
    """入库和审核读取共用裸 SVG 筛选，只去除根元素外的空白。"""
    if not isinstance(value, str):
        return None
    svg = value.strip()
    if not svg.startswith("<svg") or not svg.endswith("</svg>"):
        return None
    # XML 解析器负责拒绝多个根节点，解析前禁用声明、实体和处理指令。
    if any(token in svg for token in ("<!DOCTYPE", "<!ENTITY", "<![CDATA[", "<?", "\x00")):
        return None
    try:
        root = ElementTree.fromstring(svg)
    except (ElementTree.ParseError, UnicodeError):
        return None
    return svg if safe_drawing(root) else None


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
    pictures: PictureService, image: bytes, mime: str, user_prompt: str,
    *, before_send: Callable[[], None] | None = None,
) -> str | None:
    """沿用绘图系统提示词和共享客户端，将指定原图与完整提示词原样发送一次。"""
    result = pictures._run(
        "generate",
        picture_system_prompt.system_prompt,
        user_prompt,
        lambda: data_url(image, mime), before_send=before_send,
    )
    return extract_figure(result)
