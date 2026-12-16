import { ChevronRight } from 'lucide-react'
import { solvedToday } from '../../features/study/corrections'
import { dayLabel } from '../../features/study/lessons'
import { StudyBanner } from '../../features/study/StudyBanner'
import { subjects, type Subject } from '../subjects'
import './parent-summary.css'

interface Props {
  studentName: string
  onViewSummary: (subject: Subject) => void
}

export function ParentSummaryPage({ studentName, onViewSummary }: Props) {
  const rows = subjects.map(subject => ({ subject, count: solvedToday(subject.id).length }))
  const total = rows.reduce((sum, row) => sum + row.count, 0)

  const description = total
    ? `${studentName}今天共订正了 ${total} 道错题。`
    : `${studentName}今天还没有订正记录。`

  return (
    <main className="parent-summary">
      <StudyBanner title="家长总结" description={description} />
      <section className="paper notebook" aria-labelledby="overview-title">
        <div className="overview-title">
          <h2 id="overview-title">各科订正情况</h2>
          <span>{dayLabel()}</span>
        </div>
        {rows.map(({ subject, count }) => {
          const { id, name, icon: Icon } = subject
          return (
            <button key={id} className="subject-row" data-subject={id} onClick={() => onViewSummary(subject)}>
              <Icon />
              <strong>{name}</strong>
              <span>已订正 {count} 题</span>
              <span className="detail-link">查看详情<ChevronRight size={17} /></span>
            </button>
          )
        })}
      </section>
    </main>
  )
}
