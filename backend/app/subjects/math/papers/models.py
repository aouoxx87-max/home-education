from typing import Annotated, Literal, Self

from pydantic import AfterValidator, BaseModel, Field, model_validator

from .documents import Geometry

Coordinate = Annotated[float, Field(ge=0, le=1, strict=True)]


def check_area(rect: tuple[float, float, float, float]):
    left, top, right, bottom = rect
    if right <= left or bottom <= top:
        raise ValueError("选框没有面积")
    return rect


Box = Annotated[
    tuple[Coordinate, Coordinate, Coordinate, Coordinate], AfterValidator(check_area)
]


class Writing(BaseModel):
    kind: Literal["text", "formula", "option", "subquestion"]
    text: str = Field(max_length=8000)
    uncertain: list[int] = Field(default_factory=list)


class Figure(BaseModel):
    kind: Literal["figure"] = "figure"
    box: Box
    file: str = ""


class Question(BaseModel):
    number: str = Field(max_length=32)
    category: Literal["填空题", "选择题", "应用题", "计算题", "判断题", "其他"]
    box: Box
    blocks: list[Annotated[Writing | Figure, Field(discriminator="kind")]]


class Revision(Question):
    id: str = Field(pattern=r"^[0-9a-f]{32}$")
    topic: str = Field(default="", max_length=64)
    answers: dict[str, Annotated[str, Field(max_length=180)]] = Field(
        default_factory=dict, max_length=100
    )
    explanation: str = Field(default="", max_length=4000)
    geometry: Geometry | None = None
    version: int = Field(ge=0)
    confirm: bool
    reviewed: bool = False

    @model_validator(mode="after")
    def check_content(self) -> Self:
        if (
            len(self.blocks) > 300
            or sum(isinstance(b, Figure) for b in self.blocks) > 30
        ):
            raise ValueError("内容过多")
        l, t, r, b = self.box
        if any(
            isinstance(part, Figure)
            and not (
                l <= part.box[0] < part.box[2] <= r
                and t <= part.box[1] < part.box[3] <= b
            )
            for part in self.blocks
        ):
            raise ValueError("配图不得超出本题题框")
        if self.confirm and (
            not self.blocks
            or not self.number.strip()
            or any(isinstance(b, Writing) and not b.text.strip() for b in self.blocks)
        ):
            raise ValueError("请补全内容再确认")
        return self
