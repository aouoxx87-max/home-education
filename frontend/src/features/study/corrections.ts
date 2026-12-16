import { dayLabel, type Question, type SubjectId } from './lessons'

const prefix = 'xingya.solved.'

export function countToday() {
  const today = dayLabel()
  return Object.keys(localStorage)
    .filter(key => key.startsWith(prefix) && localStorage.getItem(key) === today).length
}

export function solvedToday(subject: SubjectId) {
  const today = dayLabel()
  const keyPrefix = `${prefix}${subject}.`
  return Object.keys(localStorage)
    .filter(key => key.startsWith(keyPrefix) && localStorage.getItem(key) === today)
    .map(key => Number(key.slice(keyPrefix.length)))
    .filter(Number.isInteger)
}

export function saveCorrection(subject: SubjectId, id: number) {
  localStorage.setItem(`${prefix}${subject}.${id}`, dayLabel())
}

export function applyCorrections(subject: SubjectId, questions: Question[]) {
  return questions.map(question => {
    const key = `${prefix}${subject}.${question.id}`
    // 旧版用题干作为键，首次加载对应题目时迁移，保留原订正日期。
    const legacyKey = prefix + question.prompt
    const oldDate = localStorage.getItem(legacyKey)
    if (oldDate) {
      localStorage.setItem(key, oldDate)
      localStorage.removeItem(legacyKey)
    }
    return { ...question, mastered: question.mastered || Boolean(localStorage.getItem(key)) }
  })
}
