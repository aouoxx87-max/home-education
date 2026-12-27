import json
import re
from xml.etree import ElementTree as ET

from .figure import ELEMENTS, SHAPES, SVG_NAMESPACE, safe_attribute

ANIMATIONS = {"animate", "set", "animateTransform", "animateMotion"}
TIMING = {"begin", "dur", "end", "fill"}
TWEEN = {"from", "to", "by", "values", "keyTimes", "keySplines", "calcMode", "additive"}
NUMERIC = set("""x y x1 x2 y1 y2 cx cy r rx ry dx dy width height opacity fill-opacity
    stroke-opacity stroke-width stroke-dashoffset stroke-dasharray font-size points""".split())
NUMBER = r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)"
NUMBERS = rf"{NUMBER}%?(?:[,\s]+{NUMBER}%?)*"
PATH = r"[Mm][MmZzLlHhVvCcSsQqTtAaEe0-9+.,\s-]+"
TRANSFORMS = {"translate", "scale", "rotate", "skewX", "skewY"}


def safe_animation(value: object) -> str | None:
    """生成和查询共用同一入口，只接受带旁白和可见动画的单个 SVG。"""
    if not isinstance(value, str) or len(value) > 15000:
        return None
    if not value.startswith("<svg") or not value.endswith("</svg>"):
        return None
    if any(token in value for token in ("<!DOCTYPE", "<!ENTITY", "<?", "\x00")):
        return None
    try:
        root = ET.fromstring(value)
        if root.tag != SVG_NAMESPACE + "svg" or root.get("viewBox", "").split() != ["0", "0", "800", "500"]:
            return None
        notes = root.findall(SVG_NAMESPACE + "metadata")
        if len(notes) != 1 or not valid_narration(notes[0]):
            return None
        return value if valid_scene(root) else None
    except (ET.ParseError, ValueError, UnicodeError, RecursionError):
        return None


def valid_narration(node: ET.Element) -> bool:
    """旁白只能是按秒递增的纯文本数组，供播放器定位步骤。"""
    if node.attrib != {"id": "narration"} or len(node):
        return False
    steps = json.loads(node.text or "")
    if not isinstance(steps, list) or not 3 <= len(steps) <= 6:
        return False
    previous = -1
    for step in steps:
        if not isinstance(step, dict) or set(step) != {"begin", "text"}:
            return False
        begin, text = step["begin"], step["text"]
        if type(begin) not in (int, float) or not 0 <= begin < 40 or begin <= previous:
            return False
        if not isinstance(text, str) or not text.strip() or re.search(r"[<>&]", text):
            return False
        previous = begin
    return True


def valid_scene(root: ET.Element) -> bool:
    """复用静态属性筛选，动画仅可直接修改本图的父图元，禁止嵌套指令。"""
    drawn = animated = False
    stack = [(root, False)]
    while stack:
        node, definition = stack.pop()
        tag = node.tag.removeprefix(SVG_NAMESPACE)
        if node is not root and (not node.tag.startswith(SVG_NAMESPACE) or tag not in ELEMENTS):
            return False
        if not all(safe_attribute(k, v) for k, v in node.items()):
            return False
        definition = definition or tag in ("defs", "marker")
        drawn |= not definition and tag in SHAPES
        for child in node:
            if node is root and child.tag == SVG_NAMESPACE + "metadata":
                continue
            name = child.tag.removeprefix(SVG_NAMESPACE)
            if name in ANIMATIONS and child.tag.startswith(SVG_NAMESPACE):
                if definition or len(child) or not valid_effect(name, child.attrib):
                    return False
                animated = True
            else:
                stack.append((child, definition))
    return drawn and animated


def seconds(value: str) -> float:
    """只解析时间偏移，拒绝事件、脚本、同步引用或无限时间。"""
    match = re.fullmatch(rf"({NUMBER})(ms|s)?", value.strip())
    if not match:
        raise ValueError("无效动画时间")
    return float(match[1]) / (1000 if match[2] == "ms" else 1)


def valid_effect(tag: str, attrs: dict[str, str]) -> bool:
    """分别限定四种 SMIL 指令的时钟、目标、插值与路径。"""
    begin = seconds(attrs.get("begin", "0"))
    end = seconds(attrs.get("end", "40"))
    if not 0 <= begin < end <= 40 or attrs.get("fill", "freeze") not in ("freeze", "remove"):
        return False
    if tag != "set" or attrs.get("dur", "indefinite") != "indefinite":
        if not 0 < seconds(attrs.get("dur", "")) <= 40 - begin + 1e-9:
            return False
    if tag == "set":
        return attrs.keys() <= TIMING | {"attributeName", "to"} and safe_value(
            attrs.get("attributeName", ""), attrs.get("to", "")
        )
    if attrs.get("calcMode", "linear") not in {"linear", "discrete", "paced", "spline"}:
        return False
    if attrs.get("additive", "replace") not in {"replace", "sum"}:
        return False
    for key in ("keyTimes", "keySplines", "keyPoints"):
        if key in attrs and not re.fullmatch(r"[\d\s.,;]+", attrs[key]):
            return False
    target = attrs.get("attributeName", "")
    allowed = TIMING | TWEEN
    if tag == "animateMotion":
        allowed |= {"path", "rotate", "keyPoints"}
        if not re.fullmatch(rf"auto|auto-reverse|{NUMBER}", attrs.get("rotate", "0")):
            return False
        if "path" in attrs and not re.fullmatch(PATH, attrs["path"].strip()):
            return False
        target = "points"
    elif tag == "animateTransform":
        allowed |= {"type", "attributeName"}
        if target != "transform" or attrs.get("type") not in TRANSFORMS:
            return False
        target = "points"
    else:
        allowed |= {"attributeName"}
    if not attrs.keys() <= allowed or not attrs.keys() & {"to", "by", "values", "path"}:
        return False
    return all(safe_value(target, part) for key in ("from", "to", "by", "values")
               if key in attrs for part in attrs[key].split(";"))


def safe_value(target: str, value: str) -> bool:
    """按动画目标限制每个值，不接受通用属性名、资源地址或 CSS 表达式。"""
    value = value.strip()
    if target in NUMERIC:
        return bool(re.fullmatch(NUMBERS, value))
    if target in {"fill", "stroke", "color"}:
        return bool(re.fullmatch(r"#[0-9a-fA-F]{3,8}|[a-zA-Z]+|rgba?\([\d\s.,%]+\)", value))
    if target == "d":
        return bool(re.fullmatch(PATH, value))
    if target == "visibility":
        return value in {"visible", "hidden"}
    if target == "display":
        return value in {"none", "inline", "block"}
    return False
