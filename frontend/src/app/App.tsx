import { useEffect, useState } from 'react'
import { startSession, type Student } from '../api/session'
import { SchoolLayout } from '../layouts/school'

export function App() {
  const [student, setStudent] = useState<Student | null>()

  useEffect(() => {
    const failed = () => setStudent(null)
    window.addEventListener('session-failed', failed)
    enter()
    return () => window.removeEventListener('session-failed', failed)
  }, [])

  function enter() {
    setStudent(undefined)
    startSession().then(setStudent, () => setStudent(null))
  }

  return <SchoolLayout student={student} retry={enter} />
}
