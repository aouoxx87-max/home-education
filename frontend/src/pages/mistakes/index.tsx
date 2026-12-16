import { useState } from 'react'
import { ChevronDown, ListFilter, PencilLine } from 'lucide-react'
import type { Question, Subject } from '../../features/study/lessons'
import { QuestionList, type QuestionListProps } from '../../features/study/QuestionList'
import { StudyBanner } from '../../features/study/StudyBanner'
import './mistakes.css'

interface Props extends QuestionListProps {
  subject: Subject
  studentName: string
}

export function MistakesPage({ subject, studentName, items, onReview }: Props) {
  const pending = items.filter(q => !q.mastered)
  const description = pending.length
    ? `${studentName}，还有 ${pending.length} 道${subject}错题等你挑战！`
    : `太棒了！${subject}错题已全部掌握！`

  return (
    <>
      <StudyBanner title="历史错题" description={description}>
        {pending.length > 0 &&
          <button className="primary" onClick={() => onReview(pending[0])}>
            <PencilLine size={18} />开始订正
          </button>}
      </StudyBanner>
      <FilteredQuestions items={items} onReview={onReview} />
    </>
  )
}

function FilteredQuestions({ items, onReview }: QuestionListProps) {
  const [tab, setTab] = useState('全部')
  const [topic, setTopic] = useState('全部知识点')
  const topics = ['全部知识点', ...new Set(items.map(item => item.topic))]
  const matches = items.filter(item => topic === '全部知识点' || item.topic === topic)
  const groups: Record<string, Question[]> = {
    全部: matches,
    待订正: matches.filter(q => !q.mastered),
    已掌握: matches.filter(q => q.mastered),
  }

  return (
    <section className="paper notebook" aria-label="错题列表">
      <div className="filters">
        <div className="tabs">
          {Object.entries(groups).map(([name, group]) =>
            <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>
              {name}<span>{group.length}</span>
            </button>)}
        </div>
        <label className="topics">
          <ListFilter size={17} />
          <select aria-label="筛选知识点" value={topic} onChange={event => setTopic(event.target.value)}>
            {topics.map(name => <option key={name}>{name}</option>)}
          </select>
          <ChevronDown size={15} />
        </label>
      </div>
      {groups[tab].length ? <QuestionList items={groups[tab]} onReview={onReview} /> :
        <p className="empty">{tab === '待订正' ? '真棒，这里的错题都掌握了！' : '这里还没有已掌握的题目，去试一试吧！'}</p>}
    </section>
  )
}
