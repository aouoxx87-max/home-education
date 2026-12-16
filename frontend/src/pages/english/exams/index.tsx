import type { StudyPageProps } from '../../../features/study/lessons'
import { LessonRecords } from '../../../features/study/LessonRecords'
import { StudyBanner } from '../../../features/study/StudyBanner'

export function EnglishExamsPage({ questions, lessons, onReview }: StudyPageProps) {
  return (
    <>
      <StudyBanner title="近期考试" description="重看试卷里的难题，留意单词和语法。" />
      <LessonRecords subject="英语" section="近期考试" items={questions} lessons={lessons} onReview={onReview} />
    </>
  )
}
