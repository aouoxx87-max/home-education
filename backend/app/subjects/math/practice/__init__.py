from fastapi import APIRouter

from app.subjects.catalog import StudyData, records

from ..data import questions

router = APIRouter()


@router.get("/practice", summary="数学 · 最近练习")
async def get_practice() -> StudyData:
    return records(questions, "最近练习")
