import itertools
import re
from dataclasses import dataclass
from functools import cache

import cv2
import numpy as np
from rapidocr_onnxruntime import RapidOCR

from .images import ink
from .models import Box, Figure, Question, Writing

NUMBER = re.compile(r"^\s*(?:第\s*(\d+)\s*题[：:]?|(\d{1,3})\s*[.．、。:：])\s*")
OPTION = re.compile(r"[A-HＡ-Ｈ]\s*[.．、:：)）]")
FORMULA = re.compile(r"\d+(?:\.\d+)?(?:\s*[+\-÷×*/=<>≤≥−^％%xX²³]\s*[\d.]*)+")
SECTION = re.compile(r"^[一二三四五六七八九十]+[、.．]")


@cache
def engine():
    return RapidOCR(intra_op_num_threads=3, inter_op_num_threads=1)


@dataclass
class Region:
    x: int
    y: int
    right: int
    bottom: int
    crop: np.ndarray | None = None
    text: str = ""
    scores: tuple[float, ...] = ()

    @property
    def line_top(self):
        if self.crop is None and self.text:
            return self.y + (self.bottom - self.y) // 4
        return self.y

    def relative(self, page, pad=0) -> Box:
        h, w = page.shape[:2]
        return (
            max(0, self.x - pad) / w,
            max(0, self.y - pad) / h,
            min(w, self.right + pad) / w,
            min(h, self.bottom + pad) / h,
        )


@dataclass
class Group:
    number: str
    box: Box
    parts: list[Region]


def divide(page: np.ndarray) -> list[Group]:
    _h, w = page.shape[:2]
    boxes, _ = engine()(page, use_cls=False, use_rec=False)
    if not boxes:
        raise ValueError("未检测到文字")
    points = np.array(boxes, dtype=np.float32)
    crops = engine().get_crop_img_list(page, points)
    parts = [
        Region(*box.min(axis=0).astype(int), *box.max(axis=0).astype(int), crop)
        for box, crop in zip(points, crops)
        if min(crop.shape[:2]) >= 4
    ]
    if not parts:
        raise ValueError("没有可读区域")
    unit = max(6, int(np.median([p.bottom - p.y for p in parts])))
    contours, _ = cv2.findContours(
        ink(page), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE
    )
    shapes = [cv2.boundingRect(c) for c in contours]
    parts = attach_diagrams(page, parts, unit, shapes)
    parts = attach_fractions(page, parts, unit, shapes)
    # 先读靠近栏首的候选题号，选项、续行等随题识别。
    heads = [
        p
        for p in parts
        if p.crop is not None and (p.x < w * 0.28 or 0.43 * w < p.x < 0.68 * w)
    ]
    read(heads, prefix=True)
    anchors = [p for p in heads if NUMBER.match(p.text)]
    right = [p.x for p in anchors if p.x > w * 0.43]
    edges = [0, w]
    if right and any(p.right < min(right) for p in anchors):
        edges.insert(1, min(right) - unit // 2)
    result = []
    for left, end in itertools.pairwise(edges):
        column = [p for p in parts if left <= p.x < end]
        result.extend(group_column(page, column, unit, left, end))
    if not result:
        raise ValueError("未识别到题目")
    return result


def read(items: list[Region], prefix=False):
    if not items:
        return
    crops = [p.crop for p in items]
    if prefix:
        crops = [crop[:, : 3 * crop.shape[0]] for crop in crops]
    predictions, _ = engine().text_rec(crops, return_word_box=True)
    for region, (text, _, details) in zip(items, predictions):
        region.text = text
        region.scores = tuple(details[-1])


def attach_fractions(page, parts, unit, shapes):
    # 通用行识别会跳过竖排分数，单独读取分数线上下的数字。
    digits = [
        (x, y, w, h)
        for x, y, w, h in shapes
        if 0.3 * unit < h < 1.15 * unit and w < unit
    ]
    for x, y, w, h in shapes:
        if not 0.5 * unit < w < 2.5 * unit or h > 0.16 * unit or w < 6 * h:
            continue
        nearby = [
            (t, t + b)
            for l, t, a, b in digits
            if x <= l and l + a <= x + w and abs(t + b / 2 - y) < unit
        ]
        above = [t for t, b in nearby if b <= y]
        below = [b for t, b in nearby if t >= y + h]
        if not above or not below:
            continue
        top = max(0, min(above) - 4)
        bottom = min(page.shape[0], max(below) + 4)
        crops = [page[top:y, x : x + w], page[y + h : bottom, x : x + w]]
        values, _ = engine().text_rec(crops, return_word_box=True)
        if not all(s.isdecimal() and prob > 0.65 for s, prob, _ in values):
            continue
        num, den = values
        scores = (*num[2][-1], 1, *den[2][-1])
        parts = [
            p
            for p in parts
            if not (
                x <= (p.x + p.right) / 2 <= x + w
                and top <= (p.y + p.bottom) / 2 <= bottom
            )
        ]
        parts.append(
            Region(x, top, x + w, bottom, text=f"{num[0]}/{den[0]}", scores=scores)
        )
    return parts


def attach_diagrams(page, parts, unit, shapes):
    h, w = page.shape[:2]
    for x, y, a, b in shapes:
        if a < 2 * unit or b < 1.6 * unit or a * b > w * h * 0.55:
            continue
        diagram = Region(x, y, x + a, y + b)
        # 图内及贴近轮廓的短标注随图保存，避免尺寸被拆成下一行题干。
        labels = [
            p
            for p in parts
            if p.crop is not None
            and p.right - p.x < unit * 4
            and x - unit < p.right
            and p.x < x + a + unit
            and y - unit < p.bottom
            and p.y < y + b + unit
        ]
        for p in labels:
            diagram.x = min(diagram.x, p.x)
            diagram.y = min(diagram.y, p.y)
            diagram.right = max(diagram.right, p.right)
            diagram.bottom = max(diagram.bottom, p.bottom)
        parts = [p for p in parts if not any(p is label for label in labels)]
        parts.append(diagram)
    return parts


def group_column(page, parts, unit, left, end):
    rows = []
    for p in sorted(parts, key=lambda p: p.line_top):
        if not rows or p.line_top - rows[-1][0].line_top > unit * 0.48:
            rows.append([])
        rows[-1].append(p)
    for row in rows:
        row.sort(key=lambda p: p.x)
    starts = [i for i, row in enumerate(rows) if NUMBER.match(row[0].text)]
    if not starts:
        starts = [
            i
            for i, row in enumerate(rows)
            if not SECTION.match(row[0].text)
            and (
                i == 0
                or row[0].y - max(p.bottom for p in rows[i - 1]) > unit * 1.4
                and not OPTION.match(row[0].text)
                and row[0].crop is not None
            )
        ]
    for i, start in enumerate(starts):
        stop = starts[i + 1] if i + 1 < len(starts) else len(rows)
        items = [
            p for row in rows[start:stop] if not SECTION.match(row[0].text) for p in row
        ]
        head = items[0]
        number = NUMBER.match(head.text)
        label = next(filter(None, number.groups())) if number else str(i + 1)
        bounds = Region(
            max(left, min(p.x for p in items) - unit),
            min(p.y for p in items),
            end - unit // 2,
            max(p.bottom for p in items),
        )
        yield Group(label, bounds.relative(page, unit // 3), items)


def recognize(page: np.ndarray, group: Group) -> Question:
    read([p for p in group.parts if p.crop is not None])
    head = group.parts[0]
    if number := NUMBER.match(head.text):
        head.text = head.text[number.end() :]
        head.scores = head.scores[number.end() :]
    blocks = []
    for part in group.parts:
        if part.crop is None and not part.text:
            blocks.append(Figure(box=part.relative(page, 8)))
        elif part.text.strip():
            blocks.extend(parse_line(part))
    if not blocks:
        raise ValueError("题目为空")
    body = "".join(b.text for b in blocks if isinstance(b, Writing))
    if any(b.kind == "option" for b in blocks) or "选择" in body:
        category = "选择题"
    elif "判断" in body or "对错" in body:
        category = "判断题"
    elif re.search(r"填空|[（(]\s*[)）]|_{2,}", body):
        category = "填空题"
    elif re.search(r"多少|几[个颗米]|[？?]|如图|下图", body) or any(
        b.kind == "figure" for b in blocks
    ):
        category = "应用题"
    elif any(b.kind == "formula" for b in blocks) or "计算" in body:
        category = "计算题"
    else:
        category = "其他"
    return Question(
        number=group.number, category=category, box=group.box, blocks=blocks
    )


def parse_line(part: Region):
    text = re.sub(r"(?<=[\u4e00-\u9fff])°$", "。", part.text).replace("（)", "（）")
    options = [m.start() for m in OPTION.finditer(text)]
    pieces = []
    start = 0
    stop = options[0] if options else len(text)
    for match in FORMULA.finditer(text, 0, stop):
        pieces.extend(
            [("text", start, match.start()), ("formula", match.start(), match.end())]
        )
        start = match.end()
    pieces.append(("text", start, stop))
    pieces.extend(("option", i, j) for i, j in zip(options, options[1:] + [len(text)]))
    for kind, i, j in pieces:
        value = text[i:j]
        offset = i + len(value) - len(value.lstrip())
        value = value.strip()
        if value:
            uncertain = [
                k
                for k, (c, score) in enumerate(zip(value, part.scores[offset:]))
                if score < (0.985 if c.isdigit() else 0.8)
                and (c.isalnum() or c in "+-×÷=")
            ]
            yield Writing(kind=kind, text=value, uncertain=uncertain)
