import { options, recognitionFailure, recognitionWait } from './request'

export type Region = { x: number; y: number; w: number; h: number }
export type Item = {
  label: string
  text: string
  section: string | null
  hasFigure: boolean
  hasMistakeMark: boolean
  isListening: boolean
  unclear: boolean
  partial: boolean
  regions: Region[]
  revision: number
  removed: boolean
  selected: boolean
  origin_id: number | null
  attempt: number
  status: 0 | 1 | 2
}
export type Page = {
  readonly parent: number // 本次只读请求的父图编号，不是服务端尝试令牌。
  phase: 'idle' | 'processing' | 'ready' | 'failed'
  version: number
  quality: 'clear' | 'blurry' | 'partial' | null
  questions: Item[]
}
export type Target = { version: number; position: number; attempt: number; revision: number; regions: Region[] }
export type Cut = Target & { file: Blob }

/** 仅显式写入使用 POST。回执异常由页面通过只读接口核对。 */
async function request(id: number, action: string, signal: AbortSignal, init: RequestInit = {}) {
  // 独立分题沿用原等待时间；不随双阶段预算调整。
  const wait = action === 'confirm' ? recognitionWait : action === 'identify' ? 625_000 : 60_000
  const response = await fetch('/multi/' + action + '?id=' + id, {
    ...options, ...init,
    signal: AbortSignal.any([signal, AbortSignal.timeout(wait)]),
  })
  if (!response.ok) {
    if (action === 'confirm') throw await recognitionFailure(response, 'crop')
    const error = await response.json().catch(() => null)
    throw new Error(typeof error?.detail === 'string' ? error.detail : '请求失败，请刷新核对')
  }
  return response
}

/** 只有可定位的状态和完整的有序框才能授权确认或用于对账。 */
function validSnapshot(row: Item) {
  return row && typeof row.text === 'string' && typeof row.removed === 'boolean' && typeof row.selected === 'boolean' &&
    Number.isSafeInteger(row.revision) && row.revision >= 0 && Number.isSafeInteger(row.attempt) && row.attempt >= 0 &&
    [0, 1, 2].includes(row.status) && (row.attempt ? Number.isSafeInteger(row.origin_id) && row.origin_id! > 0 :
      row.status === 0 && row.origin_id === null) && Array.isArray(row.regions) && row.regions.length <= 4 &&
    row.regions.every(r => r && [r.x, r.y, r.w, r.h].every(Number.isSafeInteger) && r.x >= 0 && r.y >= 0 &&
      r.w > 0 && r.h > 0 && r.x + r.w <= 1000 && r.y + r.h <= 1000)
}

/** 只读分题结果与进度，保留取得它的父图编号。 */
export async function getPage(id: number, signal: AbortSignal): Promise<Page> {
  const data = await (await request(id, 'query', signal)).json()
  if (!['idle', 'processing', 'ready', 'failed'].includes(data?.phase) ||
      !Number.isSafeInteger(data.version) || !Array.isArray(data.questions) || !data.questions.every(validSnapshot))
    throw new Error('分题结果不完整，请刷新')
  return { ...data, parent: id }
}

/** 按图片自带的 EXIF 方向解码，显示和裁切共用同一个位图。 */
export async function getImage(id: number, signal: AbortSignal) {
  const blob = await (await request(id, 'image', signal)).blob()
  if (!['image/jpeg', 'image/png'].includes(blob.type)) throw new Error('原图格式无效')
  return createImageBitmap(blob, { imageOrientation: 'from-image' })
}

/** 提交当前分题版本，服务端从原图库取图。 */
export async function identify(id: number, version: number, signal: AbortSignal) {
  await request(id, 'identify', signal, {
    method: 'POST', headers: { ...options.headers, 'If-Match': '"' + version + '"' },
  })
}

/** 发送弹窗展示的同一份二进制裁图及其来源位置。 */
export async function confirm(id: number, cut: Cut, signal: AbortSignal) {
  const { file, ...item } = cut
  const body = new FormData()
  body.append('item', JSON.stringify(item))
  body.append('image', file, file.type === 'image/png' ? 'crop.png' : 'crop.jpg')
  const response = await request(id, 'confirm', signal, { method: 'POST', body })
  const receipt = await response.json()
  if (receipt?.position !== item.position || receipt.status !== 2 || !Number.isSafeInteger(receipt.origin_id) || receipt.origin_id < 1)
    throw new Error('提交结果不明，请刷新核对')
  return receipt.origin_id as number
}


/** 仅保存当前分题的可见性，撤销使用服务端记录的勾选和题框。 */
export async function setVisibility(id: number, item: Target & { removed: boolean; selected: boolean }, signal: AbortSignal) {
  const response = await request(id, 'visibility', AbortSignal.any([signal, AbortSignal.timeout(20_000)]), {
    method: 'POST', headers: { ...options.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(item),
  })
  const state = await response.json()
  if (state?.removed !== item.removed || state.revision !== item.revision + 1 || !Array.isArray(state.regions))
    throw new Error('修改结果不明，请刷新核对')
  return state as Pick<Item, 'removed' | 'revision' | 'regions' | 'selected'>
}
