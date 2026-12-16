import { ChevronRight, CircleCheck } from 'lucide-react'
import { dayLabel, type Lesson, type Question } from './lessons'

export interface QuestionListProps {
  items: Question[]
  lessons: Record<number, Lesson>
  onReview: (question: Question) => void
}

export function QuestionList({ items, lessons, onReview }: QuestionListProps) {
  return (
    <ol className="question-list">
      {items.map((item, index) => {
        const lesson = lessons[item.source]
        return (
          <li key={item.prompt}>
            <span className="number">{String(index + 1).padStart(2, '0')}</span>
            <div className="question">
              <div className="metadata">
                <strong>{item.topic}</strong>
                <span>{lesson.title}</span>
                <span>{dayLabel(lesson.days_ago)}</span>
              </div>
              <h3>{item.prompt}</h3>
            </div>
            <button className={item.mastered ? 'solved action' : 'action'} onClick={() => onReview(item)}>
              {item.mastered ? <><CircleCheck size={16} />已掌握</> : <>去订正<ChevronRight size={16} /></>}
            </button>
          </li>
        )
      })}
    </ol>
  )
}
