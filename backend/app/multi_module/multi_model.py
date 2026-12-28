from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator, ValidationError


class Region(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    x: int = Field(ge=0, lt=1000)
    y: int = Field(ge=0, lt=1000)
    w: int = Field(gt=0, le=1000)
    h: int = Field(gt=0, le=1000)

    @model_validator(mode="after")
    def bounds(self):
        """拒绝越出原图的归一化矩形。"""
        if self.x + self.w > 1000 or self.y + self.h > 1000:
            raise ValueError("题框超出原图")
        return self


Regions = Annotated[list[Region], Field(max_length=4)]


class Item(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    label: str = ""
    text: str = ""
    regions: Regions = Field(default_factory=list)
    hasFigure: bool
    hasMistakeMark: bool
    isListening: bool
    unclear: bool
    partial: bool
    section: str | None = None

    @field_validator("regions", mode="wrap")
    @classmethod
    def usable_regions(cls, value, handler):
        """模型给出不完整定位时整题留待补框，绝不只取部分区域或猜测位置。"""
        try:
            return handler(value)
        except ValidationError:
            return []


class Split(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    quality: Literal["clear", "blurry", "partial"]
    questions: list[Item]


class Target(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    version: int = Field(ge=1, le=2**63 - 1)
    revision: int = Field(ge=0, le=2**31 - 1)
    position: int = Field(ge=0, le=2**31 - 1)
    attempt: int = Field(ge=0, le=2**31 - 1)


class Crop(Target):
    regions: Regions = Field(min_length=1)


class Visibility(Target):
    removed: bool
    selected: bool
    regions: Regions
