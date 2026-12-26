from dataclasses import dataclass, field


@dataclass(frozen=True, slots=True)
class Question:
    """按原图编号保存的识别结果，主键和 UTC 时间由数据库生成。"""

    origin_id: int
    subject: str | None = field(repr=False)
    tags: str | None = field(repr=False)
    context: str = field(repr=False)
    svg: str | None = field(default=None, repr=False)
    id: int | None = None
    create_time: str | None = None
    update_time: str | None = None
