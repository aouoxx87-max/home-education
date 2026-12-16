from fastapi import APIRouter

from app.subjects.catalog import StudyData, lessons

from ..data import questions

router = APIRouter()


@router.get("/mistakes", summary="英语 · 历史错题")
async def get_mistakes() -> StudyData:
    return StudyData(questions=questions, lessons=lessons)
