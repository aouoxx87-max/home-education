import { useEffect, useState, type ComponentType } from 'react'
import { fetchStudy } from '../../api/study'
import { applyCorrections, saveCorrection, solvedToday } from './corrections'
import type { Question, Section, StudyData, StudyPageProps, SubjectId } from './lessons'
import { ReviewDialog } from './ReviewDialog'
import './study.css'

interface Props {
  subject: SubjectId
  section: Section
  Page: ComponentType<StudyPageProps>
  studentName: string
  onPractice: () => void
  onCorrect: () => void
  onExpired: () => void
}

export function StudyContent({ subject, section, Page, studentName, onPractice, onCorrect, onExpired }: Props) {
  const [data, setData] = useState<StudyData>()
  const [review, setReview] = useState<Question | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const solved = section === 'daily-summary' ? solvedToday(subject) : []
    fetchStudy(subject, section, solved, signal)
      .then(result => {
        if (signal.aborted) return
        if (!result) return onExpired()
        setData({ ...result, questions: applyCorrections(subject, result.questions) })
      })
      .catch(() => {
        if (!signal.aborted) setFailed(true)
      })
    return () => controller.abort()
  }, [subject, section, attempt, onExpired])

  function markCorrect(question: Question) {
    saveCorrection(subject, question.id)
    setData(current => current && {
      ...current,
      questions: current.questions.map(q => q.id === question.id ? { ...q, mastered: true } : q),
    })
    onCorrect()
  }

  if (failed) {
    return (
      <div role="alert" className="paper empty">
        <p>学习记录加载失败，请稍后重试。</p>
        <button className="action" onClick={() => {
          setFailed(false)
          setAttempt(attempt + 1)
        }}>重新加载</button>
      </div>
    )
  }
  if (!data) return <div role="status" className="paper empty">正在加载学习记录…</div>

  return (
    <>
      <Page {...data} studentName={studentName} onReview={setReview} onPractice={onPractice} />
      {review && <ReviewDialog question={review} onCorrect={markCorrect} onClose={() => setReview(null)} />}
    </>
  )
}
