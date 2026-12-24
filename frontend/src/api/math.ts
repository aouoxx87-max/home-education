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
  await checkResponse(response)
  return response.json()
}

async function checkResponse(response: Response) {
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
}

export type Original = { question_id: number; create_time: string; file: File }
const originals = '/math/upload'

function validRecord(id: unknown, time: unknown) {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || typeof time !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(time)) return false
  const date = new Date(time)
  return Number.isFinite(date.getTime()) && date.toISOString() === time.replace('Z', '.000Z')
}

export async function saveOriginal(file: File, signal: AbortSignal) {
  const body = new FormData()
  body.append('image', file)
  const unknown = '未收到有效保存回执，请先刷新最近上传核对，避免重复上传。'
  let response: Response
  try {
    response = await fetch(originals, { method: 'POST', body,
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]) })
  } catch { throw new Error(unknown) }
  if (response.status === 401) await checkResponse(response)
  const json = response.headers.get('content-type')?.split(';')[0].trim() === 'application/json'
  const receipt = json ? await response.json().catch(() => null) : null
  // A 5xx can arrive after a committed write. Its text is not proof of rejection.
  if ([413, 415, 422].includes(response.status) && typeof receipt?.detail === 'string' && receipt.detail) {
    throw new Error(receipt.detail)
  }
  if (response.status !== 201 || !validRecord(receipt?.question_id, receipt?.create_time)) throw new Error(unknown)
}

export async function queryOriginals(signal: AbortSignal): Promise<Original[]> {
  const response = await fetch(originals + '/query', {
    signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]), cache: 'no-store',
  })
  await checkResponse(response)
  const form = await response.formData()
  const manifest = form.get('items')
  if (typeof manifest !== 'string') throw new Error('缺少截图清单')
  const items = JSON.parse(manifest)
  if (!Array.isArray(items) || items.length > 3) throw new Error('截图清单无效')
  return items.map(({question_id, create_time, image}) => {
    const file = form.get(image)
    if (!validRecord(question_id, create_time) || image !== `image_${question_id}` || !(file instanceof File)) {
      throw new Error('截图记录不完整')
    }
    return {question_id, create_time, file}
  })
}

export const brief = (doc: QuestionDocument) =>
  doc.blocks
    .flatMap((b) => (b.kind === 'image' ? [] : b.nodes.map((n) => (n.kind === 'blank' ? '（　）' : n.value))))
    .join('')
export const blankIds = (doc: QuestionDocument) =>
  doc.blocks.flatMap((b) =>
    b.kind === 'image' ? [] : b.nodes.flatMap((n) => (n.kind === 'blank' ? [n.blankId] : [])),
  )
