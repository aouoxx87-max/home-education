import { ChevronDown, NotebookText } from 'lucide-react'
import { dayLabel } from './lessons'
import { QuestionList, type QuestionListProps } from './QuestionList'
import './records.css'

interface Props extends QuestionListProps {
  subject: string
  section: '最近练习' | '近期考试'
}

export function LessonRecords({ subject, section, items, lessons, onReview }: Props) {
  return (
    <section aria-label={section + '记录'} className="records">
      {Object.entries(lessons).map(([source, lesson]) => {
        const mistakes = items.filter(q => q.source === Number(source))
        return (
          <details key={source} className="paper notebook">
            <summary>
              <NotebookText />
              <div>
                <h3>{subject} · {lesson.title}</h3>
                <p>{dayLabel(lesson.days_ago)}　共 {lesson.total} 题</p>
              </div>
              <span>{mistakes.length} 道错题</span><ChevronDown size={20} />
            </summary>
            <QuestionList lessons={lessons} items={mistakes} onReview={onReview} />
          </details>
        )
      })}
    </section>
  )
}
