import type { StudyPageProps } from '../../../features/study/lessons'
import { LessonRecords } from '../../../features/study/LessonRecords'
import { StudyBanner } from '../../../features/study/StudyBanner'

export function MathExamsPage({ questions, lessons, onReview }: StudyPageProps) {
  return (
    <>
      <StudyBanner title="近期考试" description="看看考试里的难题，再来挑战一次吧！" />
      <LessonRecords subject="数学" section="近期考试" items={questions} lessons={lessons} onReview={onReview} />
    </>
  )
}
