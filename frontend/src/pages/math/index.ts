import { Calculator } from 'lucide-react'
import { MathMistakesPage } from './mistakes'
import { MathPracticePage } from './practice'
import { MathExamsPage } from './exams'
import { MathDailySummaryPage } from './daily-summary'

export const math = {
  id: 'math',
  name: '数学',
  icon: Calculator,
  pages: {
    mistakes: MathMistakesPage,
    practice: MathPracticePage,
    exams: MathExamsPage,
    'daily-summary': MathDailySummaryPage,
  },
} as const
