import { options } from './request'

export type Fields = { tags: string; question_text: string; answer_text: string; analysis: string }
export type Question = Fields & {
  id: number
  origin_id: number
  difficulty_stars: number | null
  readonly svg: string | null
}

export class MissingQuestion extends Error {}

/** 只向本机同源接口请求，超时后由用户主动重试。 */
async function request(path: string, signal: AbortSignal, body?: string) {
  const response = await fetch('/question/' + path, {
    ...options,
    ...(body === undefined ? {} : {
      method: 'POST', headers: { ...options.headers, 'Content-Type': 'application/json' }, body,
    }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  })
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
    !['tags', 'question_text', 'answer_text', 'analysis'].every(name => typeof item[name] === 'string')
  ) throw new Error()
  return { ...item, svg: typeof item.svg === 'string' ? item.svg.trim() || null : null }
}

/** 仅提交原文，双编号匹配后才接受保存回执。 */
export async function saveQuestion(item: Question, signal: AbortSignal) {
  const { origin_id, tags, question_text, answer_text, analysis } = item
  const body = JSON.stringify({ origin_id, tags, question_text, answer_text, analysis })
  const receipt = await (await request('save', signal, body)).json()
  if (receipt?.origin_id !== origin_id || receipt.id !== item.id) throw new Error()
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
