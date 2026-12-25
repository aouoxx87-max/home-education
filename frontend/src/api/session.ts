export interface Student {
  name: string
  grade: string
}

const url = '/api/session'
let session: Promise<Student>
let initializing = false

export function startSession() {
  if (initializing) return session
  initializing = true
  session = initialize().finally(() => { initializing = false })
  return session
}

async function initialize() {
  const signal = AbortSignal.timeout(10_000)
  // 同源标签页共用 Cookie，首次打开时也要避免创建两个不同的试卷库。
  return navigator.locks
    ? navigator.locks.request('paper-session', { signal }, () => loadStudent(signal))
    : loadStudent(signal)
}

async function loadStudent(signal: AbortSignal): Promise<Student> {
  const current = await fetch(url, { signal, cache: 'no-store' })
  if (current.status !== 401) {
    const student = await readStudent(current)
    if (student) return student
  }
  const created = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account: 'star', password: '123456' }),
    signal,
  })
  const student = await readStudent(created)
  if (!student) throw new Error('创建会话失败')
  return student
}

async function readStudent(response: Response): Promise<Student | null> {
  if (!response.ok) throw new Error('读取会话失败')
  const data = await response.json()
  if (data !== null && (typeof data?.name !== 'string' || typeof data?.grade !== 'string'))
    throw new Error('学生资料不完整')
  return data
}

export async function sessionFetch(url: string | URL, init: RequestInit = {}) {
  const active = session
  await active
  const response = await fetch(url, init)
  if (response.status !== 401) return response
  init.signal?.throwIfAborted()

  // 同一会话的迟到 401 共用已发起的恢复，读取最多重试一次。
  const recovery = active === session ? startSession() : session
  await recovery.catch(() => sessionFailed(recovery))
  init.signal?.throwIfAborted()
  if (init.method && init.method !== 'GET')
    throw new Error('会话已恢复，未自动重试。请先核对保存结果，再决定是否重新提交。')

  const retry = await fetch(url, init)
  if (retry.status === 401) sessionFailed(recovery)
  return retry
}

function sessionFailed(attempt: Promise<Student>): never {
  if (session === attempt) window.dispatchEvent(new Event('session-failed'))
  throw new Error('会话恢复失败，请重试')
}
