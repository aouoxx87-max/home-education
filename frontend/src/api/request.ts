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
export class RecognitionRejected extends Error {
  /** 是否在本次认领之后拒绝，决定回执对应哪一次 attempt。 */
  constructor(detail: string, readonly claimed: boolean) { super(detail) }
}

// 只认本地接口的明确回执；同状态码的代理错误或新文案宁可只读核对。
const singleRejection: Record<number, string[]> = {
  400: ['请提供唯一有效的题卡编号', '题卡操作不接受请求体'],
  404: ['题卡不存在'], 409: ['请从多题识别页面进行分题'],
}
const cropRejection: Record<number, string[]> = {
  400: ['请提供唯一有效的题卡编号'], 404: ['分题结果不存在，请返回上传页'],
  409: ['该题已提交，请刷新核对', '分题结果已变化，请刷新核对', '该分题已删除或发生变化，请刷新核对'],
  413: ['图片不能超过 16 MiB', '图片或表单过大（图片上限 16 MiB）'],
  415: ['仅支持 JPG 或 PNG 格式'],
  422: ['图片为空', '图片不能超过 2400 万像素', '仅支持单帧图片', '图片损坏，无法完整读取',
    '请通过表单提交一张图片', '请提交一个 image 文件和至多一个文本字段', '仅可提交一个 image 文件字段',
    '请提供有效的题目位置、提交版本和一至四个题框', '裁切图尺寸与题框不符，请重新调整'],
}
const afterClaim: Record<number, string[]> = {
  404: ['题卡已删除或识别已取消', '题卡已删除'],
  502: ['没有识别出有效题目，本次未入库'],
  503: ['未配置识别服务密钥'],
}

/** 公开的状态和原因同时匹配；未知结果绝不授权普通重试。 */
export async function recognitionFailure(response: Response, kind: 'single' | 'crop'): Promise<Error> {
  const detail = (await response.json().catch(() => null))?.detail
  if (afterClaim[response.status]?.includes(detail)) return new RecognitionRejected(detail, true)
  const beforeClaim = kind === 'crop' ? cropRejection : singleRejection
  if (beforeClaim[response.status]?.includes(detail) ||
      (response.status === 403 && ['只允许同源请求', '只允许本机访问'].includes(detail))) {
    return new RecognitionRejected(detail, false)
  }
  return new Error(response.status === 504 ? '等待超时，结果待核对' : '回执不明，结果待核对')
}
