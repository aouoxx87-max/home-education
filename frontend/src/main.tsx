import './base.css'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Login } from './Login'
import { School } from './School'

export interface Student {
  name: string
  grade: string
}

function App() {
  const [student, setStudent] = useState<Student | null>()
  const [error, setError] = useState('')

  useEffect(() => {
    fetch('/api/session')
      .then(readStudent)
      .then(setStudent)
      .catch(() => {
        setError('暂时连不上学园，请检查服务后再登录')
        setStudent(null)
      })
  }, [])

  async function logout() {
    try {
      const response = await fetch('/api/session', { method: 'DELETE' })
      if (!response.ok) throw new Error()
      setStudent(null)
      setError('')
    } catch {
      setError('退出失败，请稍后重试')
    }
  }

  if (student === undefined) return <div className="loading" role="status">正在进入星芽学园…</div>
  if (!student) return <Login onLogin={setStudent} initialError={error} />
  return <School student={student} onLogout={logout} error={error} />
}

async function readStudent(response: Response): Promise<Student | null> {
  if (!response.ok) throw new Error()
  return response.json()
}

createRoot(document.getElementById('root')!).render(<App />)
