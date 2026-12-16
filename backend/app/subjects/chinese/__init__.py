from fastapi import APIRouter

from . import daily_summary, exams, mistakes, practice

router = APIRouter(prefix="/chinese", tags=["语文"])
router.include_router(mistakes.router)
router.include_router(practice.router)
router.include_router(exams.router)
router.include_router(daily_summary.router)
