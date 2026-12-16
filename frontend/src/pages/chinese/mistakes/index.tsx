import type { StudyPageProps } from '../../../features/study/lessons'
import { MistakesPage } from '../../../features/study/Mistakes'

export function ChineseMistakesPage(props: StudyPageProps) {
  return <MistakesPage subject="语文" {...props} />
}
