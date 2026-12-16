import type { StudyPageProps } from '../../../features/study/lessons'
import { MistakesPage } from '../../../features/study/Mistakes'

export function EnglishMistakesPage(props: StudyPageProps) {
  return <MistakesPage subject="英语" {...props} />
}
