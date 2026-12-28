from dataclasses import dataclass, field
from typing import Literal

UploadType = Literal["single", "multi"]


@dataclass(frozen=True, slots=True)
class OriginalQuestion:
    question_id: int
    image: bytes = field(repr=False)
    create_time: str  # SQLite UTC timestamp, before API formatting
    status: int | None = 0
    type: UploadType = "single"
