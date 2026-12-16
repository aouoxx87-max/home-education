import type { StudyPageProps } from '../../../features/study/lessons'
import { DailySummaryPage } from '../../../features/study/DailySummary'

export function MathDailySummaryPage(props: StudyPageProps) {
  return <DailySummaryPage subject="数学" {...props} />
}
