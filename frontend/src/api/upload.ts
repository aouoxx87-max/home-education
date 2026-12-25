export type Original = { question_id: number; create_time: string; file: File }
const originals = '/upload'
const options = {
  credentials: 'omit',
  mode: 'same-origin',
  redirect: 'error',
  cache: 'no-store',
  headers: { 'X-Xiaoxiao-Request': '1' },
} as const

export class UnconfirmedUpload extends Error {
  constructor() {
    super('未收到有效保存回执，请先刷新最近上传核对，避免重复上传。')
  }
}

function validRecord(id: unknown, time: unknown) {
  if (
    typeof id !== 'number' ||
    !Number.isSafeInteger(id) ||
    id < 1 ||
    typeof time !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(time)
  )
    return false
  const date = new Date(time)
  return Number.isFinite(date.getTime()) && date.toISOString() === time.replace('Z', '.000Z')
}

export async function saveOriginal(file: File, signal: AbortSignal) {
  const body = new FormData()
  body.append('image', file)
  let response: Response
  try {
    response = await fetch(originals, {
      ...options,
      method: 'POST',
      body,
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    })
  } catch {
    throw new UnconfirmedUpload()
  }
  const json = response.headers.get('content-type')?.split(';')[0].trim() === 'application/json'
  const receipt = json ? await response.json().catch(() => null) : null
  // A 5xx can arrive after a committed write. Its text is not proof of rejection.
  if (
    [403, 413, 415, 422].includes(response.status) &&
    typeof receipt?.detail === 'string' &&
    receipt.detail
  ) {
    throw new Error(receipt.detail)
  }
  if (response.status !== 201 || !validRecord(receipt?.question_id, receipt?.create_time))
    throw new UnconfirmedUpload()
}

export async function queryOriginals(signal: AbortSignal): Promise<Original[]> {
  const response = await fetch(originals + '/query', {
    ...options,
    signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
  })
  if (response.status !== 200) throw new Error('截图查询失败')
  if (!response.headers.get('content-type')?.startsWith('multipart/form-data;'))
    throw new Error('截图格式无效')
  const form = await response.formData()
  const manifest = form.get('items')
  if (typeof manifest !== 'string') throw new Error('缺少截图清单')
  const items = JSON.parse(manifest)
  if (!Array.isArray(items) || items.length > 3 || [...form.keys()].length !== items.length + 1)
    throw new Error('截图清单无效')
  const ids = new Set<number>()
  return items.map(({ question_id, create_time, image }) => {
    const file = form.get(image)
    if (
      !validRecord(question_id, create_time) ||
      image !== `image_${question_id}` ||
      ids.has(question_id) ||
      !(file instanceof File) ||
      !file.size ||
      !['image/jpeg', 'image/png'].includes(file.type)
    ) {
      throw new Error('截图记录不完整')
    }
    ids.add(question_id)
    return { question_id, create_time, file }
  })
}
