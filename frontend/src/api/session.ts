export interface Student {
  name: string
  grade: string
}

export interface Credentials {
  account: string
  password: string
}

const url = '/api/session'

export async function currentStudent(): Promise<Student | null> {
  const response = await fetch(url)
  if (!response.ok) throw new Error('读取会话失败')
  return response.json()
}

export async function createSession(credentials: Credentials): Promise<Student | null> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(credentials),
  })
  if (response.status === 401) return null
  if (!response.ok) throw new Error('登录失败')
  return response.json()
}

export async function deleteSession() {
  const response = await fetch(url, { method: 'DELETE' })
  if (!response.ok) throw new Error('退出失败')
}
