import { MissingQuestion, queryQuestion, type Question } from './question'
import { options } from './request'

export const labels = { pending: '待复习', reviewing: '复习中', mastered: '已掌握' }
export type Status = keyof typeof labels
export type Counts = Record<Status | 'total', number>
export type Subject = Counts & { subject: string }
export type Card = Pick<Question, 'id' | 'origin_id' | 'question_text' | 'difficulty_stars' | 'svg'> & {
  subject: string
  review_status: Status
  tags: string[]
  create_time: string
}
export type Overview = { counts: Counts; subjects: Subject[]; recent: Card[] }
export type Page = { scope_total: number; items: Card[]; tags: string[]; counts: Counts; total: number }
export type Change = { id: number; from_status: Status; to_status: Status }
export type Detail = Question & { review_status: Status; content_version: string; record_text: string }
export type Step = {
  title: string
  explanation: string
  formula: string
  source_ref: string
  highlights: string[]
}
export class Conflict extends Error {}

/** 错题本沿用同源标记和超时，冲突交给页面重新读取，不自动重发。 */
async function request(path: string, signal?: AbortSignal, change?: Change) {
  const response = await fetch('/notebook/' + path, {
    ...options,
    ...(change && {
      method: 'POST',
      headers: { ...options.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(change),
    }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
  })
  if (response.status === 409) throw new Conflict()
  if (!response.ok) throw new Error()
  return response.json()
}

/** 在响应边界核对全量计数。 */
function validCounts(counts: Counts) {
  return ['total', 'pending', 'reviewing', 'mastered'].every(key => {
    const value = counts?.[key as keyof Counts]
    return Number.isSafeInteger(value) && value >= 0
  }) && counts.total === counts.pending + counts.reviewing + counts.mastered
}

/** 校验知识点项目，保留原始标点和顺序。 */
function strings(tags: unknown) {
  return Array.isArray(tags) && tags.every(tag => typeof tag === 'string')
}

/** 确保卡片可按双编号定位，仅允许 SVG 字符串进入隔离图片组件。 */
function validCard(card: Card) {
  return Number.isSafeInteger(card?.id) && card.id > 0 &&
    Number.isSafeInteger(card.origin_id) && card.origin_id > 0 &&
    typeof card.subject === 'string' && typeof card.question_text === 'string' &&
    Object.hasOwn(labels, card.review_status) && strings(card.tags) &&
    typeof card.create_time === 'string' && Number.isFinite(Date.parse(card.create_time)) &&
    (card.svg === null || typeof card.svg === 'string') &&
    [null, 1, 2, 3, 4, 5].includes(card.difficulty_stars)
}

/** 读取学科进度和最近三题。 */
export async function overview(signal: AbortSignal): Promise<Overview> {
  const data = await request('overview', signal)
  if (!validCounts(data?.counts) || !Array.isArray(data.subjects) ||
      !data.subjects.every((s: Subject) => validCounts(s) && typeof s.subject === 'string') ||
      !Array.isArray(data.recent) || !data.recent.every(validCard)) throw new Error()
  return data
}

/** 按当前查询条件读取一页，空页与错误响应分开展示。 */
export async function questions(query: string, signal: AbortSignal): Promise<Page> {
  const data = await request('list?' + query, signal)
  if (!validCounts(data?.counts) || !strings(data.tags) || !Number.isSafeInteger(data.scope_total) || !Number.isSafeInteger(data.total) ||
      !Array.isArray(data.items) || !data.items.every(validCard)) throw new Error()
  return data
}

/** 全文只复用审核查询，额外核对题目主键及复习状态。 */
export async function detail(id: number, origin: number, signal: AbortSignal): Promise<Detail> {
  const item = await queryQuestion(origin, signal) as Detail
  if (item.id !== id) throw new MissingQuestion()
  if (!Object.hasOwn(labels, item.review_status) || typeof item.record_text !== 'string' ||
      !validContentVersion(item.content_version)) throw new Error()
  return item
}

/** 回执对应本次条件写入才能作为撤销依据。 */
export async function review(change: Change): Promise<Change> {
  const data = await request('review', undefined, change)
  if (data?.id !== change.id || data.from_status !== change.from_status ||
      data.to_status !== change.to_status) throw new Error()
  return data
}

/** 删除只使用题目主键，明确的缺题响应表示其他页面已删。 */
export async function deleteQuestion(id: number) {
  const response = await fetch('/notebook/delete?id=' + id, {
    ...options,
    method: 'DELETE',
    signal: AbortSignal.timeout(30_000),
  })
  if (response.status === 204) return 'deleted'
  if (response.status === 404 && (await response.json()).detail === '题目不存在') return 'missing'
  throw new Error('删除题目失败')
}

/** 只接受服务端生成的内容摘要。 */
function validContentVersion(version: unknown) {
  return typeof version === 'string' && /^[0-9a-f]{64}$/.test(version)
}

export class DetailError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

/** 同源提交单项修改或生成请求，回执须属于当前题目。 */
async function submit(path: 'record' | 'stem' | 'animation', body: { id: number; [key: string]: unknown },
                      signal: AbortSignal, version?: string) {
  const response = await fetch('/notebook/' + path, {
    ...options,
    method: 'POST',
    headers: { ...options.headers, 'Content-Type': 'application/json', ...(version && { 'If-Match': '"' + version + '"' }) },
    signal: AbortSignal.any([signal, AbortSignal.timeout(path === 'animation' ? 330_000 : 30_000)]),
    body: JSON.stringify(body),
  })
  const data = await response.json()
  if (!response.ok) throw new DetailError(typeof data.detail === 'string' ? data.detail : '请求失败', response.status)
  if (data?.id !== body.id) throw new Error()
  return data
}

/** 题干单独提交，禁止从详情页写回审核的其余字段。 */
export async function saveStem(id: number, question_text: string, version: string, signal: AbortSignal) {
  const data = await submit('stem', { id, question_text }, signal, version)
  if (!validContentVersion(data.content_version)) throw new Error()
  return data.content_version as string
}

/** 记录可显式保存为空。 */
export async function saveRecord(id: number, record_text: string, signal: AbortSignal) {
  await submit('record', { id, record_text }, signal)
}

/** 只接收当前版本的文本步骤，不从模型回执读取脚本、图形或播放指令。 */
export async function generateSteps(item: Detail, signal: AbortSignal): Promise<Step[]> {
  const data = await submit('animation', { id: item.id }, signal, item.content_version)
  if (data.content_version !== item.content_version || !Array.isArray(data.steps) || !data.steps.length ||
      !data.steps.every((step: Step) => typeof step.title === 'string' && typeof step.explanation === 'string' &&
        typeof step.formula === 'string' && /^(question_text|analysis|answer_text):\d+$/.test(step.source_ref) &&
        strings(step.highlights))) throw new Error()
  return data.steps
}
