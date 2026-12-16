import type { StudyPageProps } from '../../../features/study/lessons'
import { LessonRecords } from '../../../features/study/LessonRecords'
import { StudyBanner } from '../../../features/study/StudyBanner'

export function ChineseExamsPage({ questions, lessons, onReview }: StudyPageProps) {
  return (
    <>
      <StudyBanner title="近期考试" description="重温考试里的字词和诗句，再试着答一次。" />
      <LessonRecords subject="语文" section="近期考试" items={questions} lessons={lessons} onReview={onReview} />
    </>
  )
}
