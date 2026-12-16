import type { StudyPageProps } from '../../../features/study/lessons'
import { LessonRecords } from '../../../features/study/LessonRecords'
import { StudyBanner } from '../../../features/study/StudyBanner'

export function EnglishPracticePage({ questions, lessons, onReview }: StudyPageProps) {
  return (
    <>
      <StudyBanner title="最近练习" description="回顾单词和句子，试着大声读出来。" />
      <LessonRecords subject="英语" section="最近练习" items={questions} lessons={lessons} onReview={onReview} />
    </>
  )
}
