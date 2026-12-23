"""Turn the editable OCR blocks into an ordered, safe rendering document."""

import re
from typing import Literal
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field


class Geometry(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    kind: Literal["right-kite"]
    legA: float = Field(gt=0, le=1000)
    legB: float = Field(gt=0, le=1000)
    unit: Literal["mm", "cm", "dm", "m"]
    # These are two congruent right triangles, not arbitrary kite diagonals.
    rightAngles: Literal[2]
    congruent: Literal[True]


BLANK = re.compile(
    r"\[blank:([a-zA-Z][\w-]{0,39})\]|[（(][\s　]*[)）]|_{2,}|\$([^$\n]+)\$"
)


def document(blocks, figures):
    result, ids = [], []
    for i, block in enumerate(blocks):
        kind = block["kind"]
        if kind == "figure":
            if i in figures:
                result.append({"kind": "image", "assetId": figures[i]})
            continue
        text = block["text"]
        nodes, canonical, at = [], "", 0

        def literal(value, nodes=nodes, kind=kind):
            if value:
                nodes.append(
                    {"kind": "latex" if kind == "formula" else "text", "value": value}
                )

        for m in BLANK.finditer(text):
            literal(text[at : m.start()])
            canonical += text[at : m.start()]
            if m[2]:
                nodes.append({"kind": "latex", "value": m[2]})
                canonical += m[0]
            else:
                blank = m[1] or ("b" + uuid4().hex[:10])
                if blank in ids:
                    raise ValueError("填空标识不能重复")
                ids.append(blank)
                nodes.append({"kind": "blank", "blankId": blank})
                canonical += f"[blank:{blank}]"
            at = m.end()
        literal(text[at:])
        canonical += text[at:]
        block["text"] = canonical
        result.append(
            {
                "kind": {
                    "text": "paragraph",
                    "formula": "formula",
                    "option": "option",
                    "subquestion": "subquestion",
                }[kind],
                "nodes": nodes,
            }
        )
    if not ids:
        ids.append("answer")
        result.append(
            {"kind": "paragraph", "nodes": [{"kind": "blank", "blankId": "answer"}]}
        )
    return {"schemaVersion": 1, "blocks": result}, ids


def needs_review(q):
    text = "".join(b.get("text", "") for b in q["blocks"])
    return (
        bool(q.get("warnings"))
        or not text.strip()
        or any(b.get("uncertain") for b in q["blocks"])
        or (
            any(word in text for word in ("如图", "下图", "图中"))
            and not any(b["kind"] == "figure" for b in q["blocks"])
        )
    )
