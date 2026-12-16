from fastapi import APIRouter

from app.subjects.catalog import StudyData, records

from ..data import questions

router = APIRouter()


@router.get("/exams", summary="数学 · 近期考试")
async def get_exams() -> StudyData:
    return records(questions, "近期考试")
