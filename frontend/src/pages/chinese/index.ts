import { BookOpen } from 'lucide-react'
import { ChineseMistakesPage } from './mistakes'
import { ChinesePracticePage } from './practice'
import { ChineseExamsPage } from './exams'
import { ChineseDailySummaryPage } from './daily-summary'

export const chinese = {
  id: 'chinese',
  name: '语文',
  icon: BookOpen,
  pages: {
    mistakes: ChineseMistakesPage,
    practice: ChinesePracticePage,
    exams: ChineseExamsPage,
    'daily-summary': ChineseDailySummaryPage,
  },
} as const
