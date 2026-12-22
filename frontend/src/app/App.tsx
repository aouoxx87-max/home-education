import { useCallback, useEffect, useState } from 'react'
import { currentStudent, deleteSession, type Student } from '../api/session'
import { SchoolLayout } from '../layouts/school'
import { LoginPage } from '../pages/login'

export function App() {
  const [student, setStudent] = useState<Student | null>()
  const [error, setError] = useState('')

  useEffect(() => {
    currentStudent()
      .then(setStudent)
      .catch(() => {
        setError('暂时连不上学园，请检查服务后再登录')
        setStudent(null)
      })
  }, [])

  const onExpired = useCallback(() => {
    setError('登录已过期，请重新登录')
    setStudent(null)
  }, [])

  useEffect(() => {
    window.addEventListener('math-session-expired', onExpired)
    return () => window.removeEventListener('math-session-expired', onExpired)
  }, [onExpired])

  async function logout() {
    try {
      await deleteSession()
      setStudent(null)
      setError('')
    } catch {
      setError('退出失败，请稍后重试')
    }
  }

  function login(student: Student) {
    setError('')
    setStudent(student)
  }

  if (student === undefined)
    return (
      <div className="loading" role="status">
        正在进入星芽学园…
      </div>
    )
  if (!student) return <LoginPage onLogin={login} initialError={error} />
  return <SchoolLayout student={student} onLogout={logout} onExpired={onExpired} error={error} />
}
