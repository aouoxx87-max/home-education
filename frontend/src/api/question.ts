import { publishUpdate } from './notebookEvents'
import { options } from './request'

export type Fields = { tags: string; question_text: string; answer_text: string; analysis: string }
export type Figure = {
  readonly svg: string | null
  user_prompt: string
  prompt_source: 'recorded' | 'default' | 'empty'
  figure_version: string
}
export type Question = Fields & Figure & {
  readonly id: number
  readonly origin_id: number
  difficulty_stars: number | null
}

export class SaveRejected extends Error {}
export class MissingQuestion extends Error {}

/** 只向本机同源接口请求，超时后由用户主动重试。 */
async function request(path: string, signal: AbortSignal, body?: string, version?: string) {
  const response = await fetch('/question/' + path, {
    ...options,
    ...(body === undefined ? {} : {
      method: 'POST',
      headers: {
        ...options.headers,
        'Content-Type': 'application/json',
        ...(version ? { 'If-Match': '"' + version + '"' } : {}),
      },
      body,
    }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(version ? 330_000 : 30_000)]),
  })
  if (version && response.status !== 200) {
    const error = await response.json()
    throw new DrawingError(typeof error.detail === 'string' ? error.detail : '生成失败，请稍后重试')
  }
  if (path === 'save' && [400, 401, 403, 404, 409].includes(response.status)) {
    throw new SaveRejected([401, 403].includes(response.status) ? '当前请求无保存权限' : '题目已变化或草稿编号无效')
  }
  if (response.status === 404) throw new MissingQuestion()
  if (response.status !== 200) throw new Error()
  return response
}

/** 校验来源、题目编号和字段类型，拒绝将异常响应当作空题保存。 */
export async function queryQuestion(origin: number, signal: AbortSignal): Promise<Question> {
  const response = await request('query?origin_id=' + origin, signal)
  const item = await response.json()
  if (
    item?.origin_id !== origin || !Number.isSafeInteger(item.id) || item.id < 1 ||
    ![null, 1, 2, 3, 4, 5].includes(item.difficulty_stars) ||
    !['recorded', 'default', 'empty'].includes(item.prompt_source) ||
    !validVersion(item.figure_version) ||
    !['tags', 'question_text', 'answer_text', 'analysis', 'user_prompt'].every(name => typeof item[name] === 'string')
  ) throw new Error()
  return { ...item, svg: typeof item.svg === 'string' ? item.svg.trim() || null : null }
}

/** 仅提交原文，双编号匹配后才接受保存回执。 */
export async function saveQuestion(item: Question, signal: AbortSignal) {
  const { id, origin_id, tags, question_text, answer_text, analysis } = item
  const body = JSON.stringify({ id, origin_id, tags, question_text, answer_text, analysis })
  const receipt = await (await request('save', signal, body)).json()
  if (receipt?.origin_id !== origin_id || receipt.id !== item.id) throw new Error()
  publishUpdate({ type: 'content', id: item.id })
}

/** 对照原图时只接受指定来源的二进制图片。 */
export async function queryImage(origin: number, signal: AbortSignal) {
  const response = await request('query?origin_id=' + origin + '&view=image', signal)
  const image = await response.blob()
  if (
    response.headers.get('X-Origin-Id') !== String(origin) ||
    !image.size || !['image/png', 'image/jpeg'].includes(image.type)
  ) throw new Error()
  return image
}

export class DrawingError extends Error {}

/** 接受服务器按题与配图生成的版本，普通文本保存不会改变它。 */
function validVersion(value: unknown) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}

/** 与服务端按 UTF-8 计量同一份 JSON，保留用户输入的所有空白和转义。 */
export function drawingBody(origin: number, prompt: string) {
  return JSON.stringify({ origin_id: origin, user_prompt: prompt })
}

/** 只提交来源和确认过的完整提示词，拒绝错题、错词或不完整的成功回执。 */
export async function regenerateFigure(
  item: Question, version: string, prompt: string, signal: AbortSignal,
): Promise<Figure & { svg: string }> {
  const body = drawingBody(item.origin_id, prompt)
  const receipt = await (await request('regenerate', signal, body, version)).json()
  if (
    receipt?.id !== item.id || receipt.origin_id !== item.origin_id ||
    receipt.user_prompt !== prompt || receipt.prompt_source !== 'recorded' ||
    typeof receipt.svg !== 'string' || !receipt.svg.trim() || !validVersion(receipt.figure_version)
  ) throw new Error()
  publishUpdate({ type: 'content', id: item.id })
  return receipt
}
