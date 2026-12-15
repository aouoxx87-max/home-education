import { useState } from 'react'
import {
  CalendarDays, Check, ChevronDown, ChevronRight, CircleCheck, ListFilter,
  Lightbulb, NotebookText, PartyPopper,
} from 'lucide-react'
import { Dialog } from './Dialog'
import { dayLabel, lessons, type Question, type Subject } from './lessons'

interface ListProps {
  items: Question[]
  onReview: (question: Question) => void
}

export function Mistakes({ items, onReview }: ListProps) {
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

function QuestionList({ items, onReview }: ListProps) {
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
                <span>{dayLabel(lesson.daysAgo)}</span>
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

interface RecordProps extends ListProps {
  subject: Subject
  section: '最近练习' | '近期考试'
}

export function Records({ subject, section, items, onReview }: RecordProps) {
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

export function Summary({ items, onReview, onPractice }: ListProps & { onPractice: () => void }) {
  return (
    <section className="paper notebook summary">
      <h2><CalendarDays size={21} />{dayLabel()} · 订正记录</h2>
      {items.length ? <QuestionList items={items} onReview={onReview} /> :
        <div className="empty">
          <img src="/star.svg" alt="" />
          <p>今天还没有订正记录，来复习一道题吧！</p>
          <button className="action" onClick={onPractice}>查看历史错题<ChevronRight size={16} /></button>
        </div>}
    </section>
  )
}

interface ReviewProps {
  question: Question
  onCorrect: (question: Question) => void
  onClose: () => void
}

export function Review({ question, onCorrect, onClose }: ReviewProps) {
  const [choice, setChoice] = useState('')
  const correct = question.mastered || choice === question.answer

  function choose(option: string) {
    setChoice(option)
    if (option === question.answer) onCorrect(question)
  }

  return (
    <Dialog title={question.mastered ? '题目解析' : '错题订正'} onClose={onClose}>
      <p className="prompt">{question.prompt}</p>
      <div className="answers">
        {question.options.map((option, index) => {
          const right = correct && option === question.answer
          return (
            <button key={option} disabled={correct} onClick={() => choose(option)}
              className={right ? 'right' : choice === option ? 'wrong' : ''}>
              <span>{'ABC'[index]}</span>{option}{right && <Check size={20} />}
            </button>
          )
        })}
      </div>
      <div aria-live="polite">
        {correct ? (
          <div className="feedback">
            {question.mastered ? <h3><Lightbulb size={19} />解题思路</h3> :
              <h3><PartyPopper size={19} />答对啦，又掌握了一道题！</h3>}
            <p>{question.explanation}</p>
          </div>
        ) : choice && <p className="hint">差一点！读一读题目，再选一次吧。</p>}
      </div>
      {correct && <button className="primary" onClick={onClose}>完成</button>}
    </Dialog>
  )
}
