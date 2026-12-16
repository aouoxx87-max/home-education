import { Languages } from 'lucide-react'
import { EnglishMistakesPage } from './mistakes'
import { EnglishPracticePage } from './practice'
import { EnglishExamsPage } from './exams'
import { EnglishDailySummaryPage } from './daily-summary'

export const english = {
  id: 'english',
  name: '英语',
  icon: Languages,
  pages: {
    mistakes: EnglishMistakesPage,
    practice: EnglishPracticePage,
    exams: EnglishExamsPage,
    'daily-summary': EnglishDailySummaryPage,
  },
} as const
