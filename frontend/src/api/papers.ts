import type { Geometry, QuestionDocument } from './math'
export type Box = [number, number, number, number]
export type Writing = {
  kind: 'option' | 'text' | 'formula' | 'subquestion'
  text: string
  uncertain: number[]
}
export type Figure = { kind: 'figure'; box: Box; file: string; assetId?: string }
export const figureAsset = (id: string) => '/api/subjects/math/assets/' + id
export type Block = Writing | Figure

export interface Question {
  id: string
  versionId: string
  document: QuestionDocument
  source?: 'ark' | 'manual'
  warnings?: string[]
  needsReview: boolean
  topic?: string
  answers?: Record<string, string>
  explanation?: string
  geometry?: Geometry | null
  number: string
  category: string
  position: number
  version: number
  confirmed: boolean
  box: Box
  blocks: Block[]
}

export interface Paper {
  warnings: string[]
  attempt: number
  elapsed: number
  retry_after: number
  alternatives: { attempt: number; ordinal: number; questionId?: string; editor: Pick<Question,'number'|'blocks'|'box'> }[]
  mode: 'page' | 'single'
  id: string
  name: string
  stage: 'correct' | 'layout' | 'read' | 'ready' | 'failed'
  error: string
  boxes: Box[]
  questions: Question[]
}

export type Recent = Pick<Paper, 'id' | 'name' | 'stage'> & { total: number; pending: number }
export const endpoint = '/api/subjects/math/papers'
export const asset = (id: string, name = 'page.png') => endpoint + '/' + id + '/files/' + name

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(endpoint + path, init)
  if (response.status === 401) throw new Error('登录过期')
  if (!response.ok) {
    const { detail } = await response.json()
    throw new Error(typeof detail === 'string' ? detail : '请检查图片或补全校对内容')
  }
  return response.json()
}

export function message(error: unknown, onExpired: () => void) {
  if (error instanceof Error && error.message === '登录过期') onExpired()
  return error instanceof Error && !(error instanceof TypeError) ? error.message : '暂时无法连接学园，请重试'
}

export function pending(paper: Paper) {
  return paper.questions.filter((q) => !q.confirmed)
}
