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
    difficulty_stars: int | None = None
    sub_questions: str | None = field(default=None, repr=False)
    question_text: str | None = field(default=None, repr=False)
    answer_text: str | None = field(default=None, repr=False)
    analysis: str | None = field(default=None, repr=False)
    user_prompt: str | None = field(default=None, repr=False)


@dataclass(frozen=True, slots=True, repr=False)
class ReviewEdit:
    """审核页打开时的双编号和完整原文，空字符串表示主动清空。"""

    id: int
    origin_id: int
    tags: str
    question_text: str
    answer_text: str
    analysis: str
