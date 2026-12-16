export type SubjectId = 'math' | 'chinese' | 'english'
export type Section = 'mistakes' | 'practice' | 'exams' | 'daily-summary'

export interface Lesson {
  title: string
  days_ago: number
  total: number
}

export interface Question {
  id: number
  topic: string
  prompt: string
  options: string[]
  answer: string
  explanation: string
  source: number
  mastered: boolean
}

export interface StudyData {
  questions: Question[]
  lessons: Record<number, Lesson>
}

export interface StudyPageProps extends StudyData {
  studentName: string
  onReview: (question: Question) => void
  onPractice: () => void
}

export function dayLabel(daysAgo = 0) {
  const day = new Date()
  day.setDate(day.getDate() - daysAgo)
  return day.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
}
