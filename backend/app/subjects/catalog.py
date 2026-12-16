from typing import Literal

from pydantic import BaseModel

RecordType = Literal["最近练习", "近期考试"]


class Lesson(BaseModel):
    title: str
    days_ago: int
    total: int
    kind: RecordType


class Question(BaseModel):
    id: int
    topic: str
    prompt: str
    options: list[str]
    answer: str
    explanation: str
    source: int
    mastered: bool = False


class StudyData(BaseModel):
    questions: list[Question]
    lessons: dict[int, Lesson]


lessons = {
    0: Lesson(title="每日基础练习", days_ago=1, total=10, kind="最近练习"),
    1: Lesson(title="单元小测验", days_ago=2, total=20, kind="近期考试"),
    2: Lesson(title="周末巩固练习", days_ago=4, total=10, kind="最近练习"),
    3: Lesson(title="月度综合测试", days_ago=7, total=25, kind="近期考试"),
}


def records(questions: list[Question], kind: RecordType) -> StudyData:
    selected = {key: lesson for key, lesson in lessons.items() if lesson.kind == kind}
    return StudyData(
        questions=[q for q in questions if q.source in selected],
        lessons=selected,
    )


def daily_summary(questions: list[Question], solved: set[int]) -> StudyData:
    completed = [
        q.model_copy(update={"mastered": True}) for q in questions if q.id in solved
    ]
    return StudyData(
        questions=completed,
        lessons={q.source: lessons[q.source] for q in completed},
    )
