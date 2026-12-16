import { ChevronDown, NotebookText } from 'lucide-react'
import { dayLabel, lessons, type Subject } from './lessons'
import { QuestionList, type QuestionListProps } from './QuestionList'
import './records.css'

export interface RecordPageProps extends QuestionListProps {
  subject: Subject
}

interface Props extends RecordPageProps {
  section: '最近练习' | '近期考试'
}

export function LessonRecords({ subject, section, items, onReview }: Props) {
  return (
    <section aria-label={section + '记录'} className="records">
      {lessons.map((lesson, index) => {
        if (lesson.type !== section) return null
        const mistakes = items.filter(q => q.source === index)
        return (
          <details key={lesson.title} className="paper notebook">
            <summary>
              <NotebookText />
              <div>
                <h3>{subject} · {lesson.title}</h3>
                <p>{dayLabel(lesson.daysAgo)}　共 {lesson.total} 题</p>
              </div>
              <span>{mistakes.length} 道错题</span><ChevronDown size={20} />
            </summary>
            <QuestionList items={mistakes} onReview={onReview} />
          </details>
        )
      })}
    </section>
  )
}
