import type { StudyPageProps } from '../../../features/study/lessons'
import { MistakesPage } from '../../../features/study/Mistakes'

export function MathMistakesPage(props: StudyPageProps) {
  return <MistakesPage subject="数学" {...props} />
}
