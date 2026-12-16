import { LessonRecords, type RecordPageProps } from '../../features/study/LessonRecords'
import { StudyBanner } from '../../features/study/StudyBanner'

export function ExamsPage(props: RecordPageProps) {
  return (
    <>
      <StudyBanner title="近期考试" description="看看考试里的难题，再来挑战一次吧！" />
      <LessonRecords section="近期考试" {...props} />
    </>
  )
}
