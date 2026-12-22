export const base = '/api/subjects/math'
export type Node = { kind: 'text' | 'latex'; value: string } | { kind: 'blank'; blankId: string }
export type DocBlock =
  | { kind: 'image'; assetId: string }
  | { kind: 'paragraph' | 'formula' | 'option' | 'subquestion'; nodes: Node[] }
export type QuestionDocument = { schemaVersion: 1; blocks: DocBlock[] }
export type Geometry = {
  kind: 'right-kite'
  legA: number
  legB: number
  unit: 'dm' | 'cm' | 'm' | 'mm'
  rightAngles: 2
  congruent: true
}
export type Item = {
  id: string
  versionId: string
  number: string
  category: string
  topic: string
  document: QuestionDocument
  geometry: Geometry | null
  snapshot: string | null
  canCheck: boolean
  corrected: boolean
  mastery: string
  addedAt: string
  scene: 'original' | 'similar'
}
export type Feed = { items: Item[]; total: number; next: number | null; topics: string[] }
export const img = (id: string) => `${base}/assets/${id}`
export async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(base + path, {
    signal,
    ...(body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  })
  if (response.status === 401) window.dispatchEvent(new Event('math-session-expired'))
  if (!response.ok) {
    const data = await response.json().catch(() => ({}))
    throw new Error(
      response.status === 401
        ? '登录过期'
        : typeof data.detail === 'string'
          ? data.detail
          : '请求未成功，请检查内容后重试',
    )
  }
  return response.json()
}
export const brief = (doc: QuestionDocument) =>
  doc.blocks
    .flatMap((b) => (b.kind === 'image' ? [] : b.nodes.map((n) => (n.kind === 'blank' ? '（　）' : n.value))))
    .join('')
export const blankIds = (doc: QuestionDocument) =>
  doc.blocks.flatMap((b) =>
    b.kind === 'image' ? [] : b.nodes.flatMap((n) => (n.kind === 'blank' ? [n.blankId] : [])),
  )
