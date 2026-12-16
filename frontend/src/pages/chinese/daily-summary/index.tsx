import type { StudyPageProps } from '../../../features/study/lessons'
import { DailySummaryPage } from '../../../features/study/DailySummary'

export function ChineseDailySummaryPage(props: StudyPageProps) {
  return <DailySummaryPage subject="语文" {...props} />
}
