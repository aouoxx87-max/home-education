import type { StudyPageProps } from '../../../features/study/lessons'
import { DailySummaryPage } from '../../../features/study/DailySummary'

export function EnglishDailySummaryPage(props: StudyPageProps) {
  return <DailySummaryPage subject="英语" {...props} />
}
