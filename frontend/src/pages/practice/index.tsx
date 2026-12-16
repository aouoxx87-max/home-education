import { LessonRecords, type RecordPageProps } from '../../features/study/LessonRecords'
import { StudyBanner } from '../../features/study/StudyBanner'

export function PracticePage(props: RecordPageProps) {
  return (
    <>
      <StudyBanner title="最近练习" description="回顾每次练习，看看哪里还可以进步。" />
      <LessonRecords section="最近练习" {...props} />
    </>
  )
}
