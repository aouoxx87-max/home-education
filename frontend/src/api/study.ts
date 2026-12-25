import { sessionFetch } from './session'
import type { Section, StudyData, SubjectId } from '../features/study/lessons'

export async function fetchStudy(
  subject: SubjectId, section: Section, solved: number[], signal: AbortSignal,
): Promise<StudyData> {
  const url = new URL(`/api/subjects/${subject}/${section}`, window.location.origin)
  for (const id of solved) url.searchParams.append('solved', String(id))
  const response = await sessionFetch(url, { signal })
  if (!response.ok) throw new Error('学习记录加载失败')
  return response.json()
}
