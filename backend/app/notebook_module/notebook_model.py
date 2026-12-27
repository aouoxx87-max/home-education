from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

Status = Literal["pending", "reviewing", "mastered"]


class ListQuery(BaseModel):
    """列表范围、筛选及分页，未指定学科或状态时包含全部。"""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    subject: str = ""
    keyword: str = ""
    tag: str = ""
    difficulty: int | None = Field(default=None, ge=1, le=5)
    review_status: Status | None = None
    sort: Literal["latest", "earliest", "difficulty"] = "latest"
    page: int = Field(default=1, ge=1, le=2**31 - 1)
    page_size: int = Field(default=12, ge=1, le=60)

    @field_validator("page", "page_size", "difficulty", mode="before")
    @classmethod
    def positive_decimal(cls, value: str) -> int:
        """URL 数值只接受十进制正整数字符串。"""
        if not value.isascii() or not value.isdecimal() or value.startswith("0"):
            raise ValueError
        return int(value)


class ReviewChange(BaseModel):
    """一次状态迁移或撤销，由调用方提供它实际看到的原状态。"""

    model_config = ConfigDict(extra="forbid", strict=True)

    id: int = Field(ge=1, le=2**63 - 1)
    from_status: Status
    to_status: Status
