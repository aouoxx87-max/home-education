import type { StudyPageProps } from '../../../features/study/lessons'
import { LessonRecords } from '../../../features/study/LessonRecords'
import { StudyBanner } from '../../../features/study/StudyBanner'

export function MathPracticePage({ questions, lessons, onReview }: StudyPageProps) {
  return (
    <>
      <StudyBanner title="最近练习" description="回顾每次练习，看看哪里还可以进步。" />
      <LessonRecords subject="数学" section="最近练习" items={questions} lessons={lessons} onReview={onReview} />
    </>
  )
}
