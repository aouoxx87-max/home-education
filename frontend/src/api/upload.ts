import { options, recognitionFailure, recognitionWait } from './request'

export type UploadType = 'single' | 'multi'
export type CardStatus = { question_id: number; type: UploadType; status: 0 | 1 | 2 }
export type Original = CardStatus & { create_time: string; file: File }
const originals = '/upload'

export class UnconfirmedUpload extends Error {
  constructor() {
    super('未收到有效保存回执，请先刷新最近上传核对，避免重复上传。')
  }
}

/** 校验数据库编号和严格的 UTC 秒级时间。 */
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

/** 保存单图，回执不明时要求手动核对。 */
export async function saveOriginal(file: File, type: UploadType, signal: AbortSignal) {
  const body = new FormData()
  body.append('image', file)
  body.append('type', type)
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

/** 校验清单、原图字段及状态的一一对应关系。 */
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
  const items: (CardStatus & { image: string; create_time: string })[] = parseStatuses(JSON.parse(manifest))
  if ([...form.keys()].length !== items.length + 1) throw new Error('截图清单无效')
  return items.map(({ question_id, status, type, create_time, image }) => {
    const file = form.get(image)
    if (
      !validRecord(question_id, create_time) ||
      image !== `image_${question_id}` ||
      !(file instanceof File) ||
      !file.size ||
      !['image/jpeg', 'image/png'].includes(file.type)
    ) {
      throw new Error('截图记录不完整')
    }
    return { question_id, status, type, create_time, file }
  })
}

/** 两种响应共用编号范围、去重、类型和状态校验。 */
function parseStatuses(items: unknown) {
  if (!Array.isArray(items) || items.length > 6) throw new Error('题卡清单无效')
  const ids = new Set<number>()
  for (const { question_id, status, type } of items) {
    if (
      !Number.isSafeInteger(question_id) ||
      question_id < 1 ||
      ids.has(question_id) ||
      (type !== 'single' && type !== 'multi') ||
      ![0, 1, 2].includes(status)
    )
      throw new Error('题卡状态无效')
    ids.add(question_id)
  }
  return items
}

/** 只读取可见范围的状态，不下载原图。 */
export async function queryStatuses(signal: AbortSignal): Promise<CardStatus[]> {
  const response = await fetch(originals + '/query?status_only=1', {
    ...options,
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  })
  if (response.status !== 200) throw new Error('状态查询失败')
  return parseStatuses(await response.json())
}

/** 主动识别一次，任何无效回执都需从状态查询确认。 */
export async function identifyOriginal(id: number, signal: AbortSignal) {
  const response = await fetch(originals + '/identify?id=' + id, {
    ...options,
    method: 'POST',
    signal: AbortSignal.any([signal, AbortSignal.timeout(recognitionWait)]),
  })
  if (!response.ok) throw await recognitionFailure(response, 'single')
  const item = await response.json()
  if (
    item?.question_id !== id ||
    !((response.status === 200 && item.status === 2) || (response.status === 202 && item.status === 1))
  )
    throw new Error('识别结果待核对')
  return item.status as 1 | 2
}

/** 仅接受指定题卡的删除成功回执。 */
export async function deleteOriginal(id: number, signal: AbortSignal) {
  const response = await fetch(originals + '/delete?id=' + id, {
    ...options,
    method: 'DELETE',
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  })
  if (response.status !== 204) throw new Error('删除失败')
}
