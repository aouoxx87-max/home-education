from fastapi import APIRouter

from . import daily_summary, exams, learning, papers, practice, similar

router = APIRouter(prefix="/math", tags=["数学"])
router.include_router(learning.router)
router.include_router(practice.router)
router.include_router(exams.router)
router.include_router(daily_summary.router)
router.include_router(papers.router)
router.include_router(similar.router)
