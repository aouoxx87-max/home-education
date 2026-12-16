from typing import Annotated

from fastapi import APIRouter, Query

from app.subjects.catalog import StudyData, daily_summary

from ..data import questions

router = APIRouter()


@router.get("/daily-summary", summary="英语 · 每日总结")
async def get_daily_summary(
    solved: Annotated[set[int], Query(default_factory=set)],
) -> StudyData:
    return daily_summary(questions, solved)
