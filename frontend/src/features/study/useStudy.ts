import { useState } from 'react'
import { dayLabel, questions, type Question, type Subject } from './lessons'

const correctionKey = 'xingya.solved.'

export function useStudy(subject: Subject) {
  const [corrections, setCorrections] = useState(loadCorrections)
  const today = dayLabel()
  const items = questions[subject].map(q => ({
    ...q, mastered: Boolean(q.mastered || corrections[q.prompt]),
  }))
  const totalToday = Object.values(corrections).filter(date => date === today).length
  const completedToday = items.filter(q => corrections[q.prompt] === today)

  function markCorrect(question: Question) {
    localStorage.setItem(correctionKey + question.prompt, today)
    setCorrections({ ...corrections, [question.prompt]: today })
  }

  return { items, totalToday, completedToday, markCorrect }
}

function loadCorrections() {
  const saved: Record<string, string> = {}
  for (const question of Object.values(questions).flat()) {
    const date = localStorage.getItem(correctionKey + question.prompt)
    if (date) saved[question.prompt] = date
  }
  return saved
}
