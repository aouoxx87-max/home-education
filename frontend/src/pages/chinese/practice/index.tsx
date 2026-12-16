import type { StudyPageProps } from '../../../features/study/lessons'
import { LessonRecords } from '../../../features/study/LessonRecords'
import { StudyBanner } from '../../../features/study/StudyBanner'

export function ChinesePracticePage({ questions, lessons, onReview }: StudyPageProps) {
  return (
    <>
      <StudyBanner title="最近练习" description="读一读练习里的字词，看看哪些还拿不准。" />
      <LessonRecords subject="语文" section="最近练习" items={questions} lessons={lessons} onReview={onReview} />
    </>
  )
}
