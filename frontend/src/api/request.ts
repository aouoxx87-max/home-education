export const options = {
  credentials: 'omit',
  mode: 'same-origin',
  redirect: 'error',
  cache: 'no-store',
  headers: { 'X-Xiaoxiao-Request': '1' },
} as const

// 单图识别、确认裁图都可能先识别再配图；这是客户端等待预算，不是上游总时限。
export const recognitionWait = 625_000
export const chargedRetry = '可能再次计费，仍要重试'
export class RecognitionRejected extends Error {}

/** 只有明确的业务回执才能跳过不明结果对账，不能把网关的 502 当作空题。 */
export async function recognitionFailure(response: Response): Promise<Error> {
  const detail = (await response.json().catch(() => null))?.detail
  if (typeof detail === 'string' && detail && (
    [400, 403, 404, 409, 413, 415, 422].includes(response.status) ||
    (response.status === 503 && detail === '未配置识别服务密钥') ||
    (response.status === 502 && detail === '没有识别出有效题目，本次未入库')
  )) return new RecognitionRejected(detail)
  return new Error(response.status === 504 ? '等待超时，结果待核对' : '回执不明，结果待核对')
}
