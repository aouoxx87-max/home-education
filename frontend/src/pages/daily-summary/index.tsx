import { CalendarDays, ChevronRight } from 'lucide-react'
import { dayLabel, type Subject } from '../../features/study/lessons'
import { QuestionList, type QuestionListProps } from '../../features/study/QuestionList'
import { StudyBanner } from '../../features/study/StudyBanner'
import './daily-summary.css'

interface Props extends QuestionListProps {
  subject: Subject
  onPractice: () => void
}

export function DailySummaryPage({ subject, items, onReview, onPractice }: Props) {
  return (
    <>
      <StudyBanner title="每日总结" description={`今天你已经订正了 ${items.length} 道${subject}错题。`} />
      <section className="paper notebook summary">
        <h2><CalendarDays size={21} />{dayLabel()} · 订正记录</h2>
        {items.length ? <QuestionList items={items} onReview={onReview} /> :
          <div className="empty">
            <img src="/star.svg" alt="" />
            <p>今天还没有订正记录，来复习一道题吧！</p>
            <button className="action" onClick={onPractice}>查看历史错题<ChevronRight size={16} /></button>
          </div>}
      </section>
    </>
  )
}
