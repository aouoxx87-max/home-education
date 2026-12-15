import { useState } from 'react'
import {
  BookOpen, BookX, Calculator, ChevronDown, ChevronRight, ClipboardCheck,
  Languages, LogOut, NotebookPen, PencilLine, PieChart, Star,
} from 'lucide-react'
import { Dialog } from './Dialog'
import { dayLabel, questions, subjects, type Question, type Subject } from './lessons'
import { Mistakes, Records, Summary, Review } from './Study'
import type { Student } from './main'
import './school.css'

const subjectIcons = { 数学: Calculator, 语文: BookOpen, 英语: Languages }
const sections = [
  { name: '历史错题', icon: BookX },
  { name: '最近练习', icon: NotebookPen },
  { name: '近期考试', icon: ClipboardCheck },
  { name: '每日总结', icon: PieChart },
] as const
type Section = typeof sections[number]['name']

interface Props {
  student: Student
  onLogout: () => void
  error: string
}

export function School({ student, onLogout, error }: Props) {
  const [subject, setSubject] = useState<Subject>('数学')
  const [section, setSection] = useState<Section>('历史错题')
  const [profileOpen, setProfileOpen] = useState(false)
  const [review, setReview] = useState<Question | null>(null)
  const [corrections, setCorrections] = useState(loadCorrections)

  const today = dayLabel()
  const totalToday = Object.values(corrections).filter(date => date === today).length
  const items = questions[subject].map(q => ({
    ...q, mastered: Boolean(q.mastered || corrections[q.prompt]),
  }))
  const pending = items.filter(q => !q.mastered)
  const completedToday = items.filter(q => corrections[q.prompt] === today)
  const description = {
    历史错题: pending.length
      ? `${student.name}，还有 ${pending.length} 道${subject}错题等你挑战！`
      : `太棒了！${subject}错题已全部掌握！`,
    最近练习: '回顾每次练习，看看哪里还可以进步。',
    近期考试: '看看考试里的难题，再来挑战一次吧！',
    每日总结: `今天你已经订正了 ${completedToday.length} 道${subject}错题。`,
  }

  function markCorrect(question: Question) {
    localStorage.setItem('xingya.solved.' + question.prompt, today)
    setCorrections({ ...corrections, [question.prompt]: today })
  }

  return (
    <div className="school">
      <header>
        <div className="header-inner">
          <img className="wordmark" src="/wordmark.svg" alt="星芽学园" />
          <nav aria-label="学科" className="subjects">
            {subjects.map(name => {
              const Icon = subjectIcons[name]
              return (
                <button key={name} aria-current={name === subject} onClick={() => {
                  setSubject(name)
                  setSection('历史错题')
                }}>
                  <Icon />{name}
                </button>
              )
            })}
          </nav>
          <button className="profile" onClick={() => setProfileOpen(true)} aria-label="个人信息">
            <img src="/star.svg" alt="" /> <span>{student.name}</span><ChevronDown size={17} />
          </button>
        </div>
      </header>
      <div className="workspace">
        <aside>
          <nav aria-label={subject + '学习菜单'} className="sections paper">
            {sections.map(({ name, icon: Icon }) => (
              <button key={name} aria-current={name === section} onClick={() => setSection(name)}>
                <Icon />{name}<ChevronRight className="chevron" size={17} />
              </button>
            ))}
          </nav>
          <div className="goal paper">
            <h2>今日目标</h2>
            <div className="stars" aria-hidden="true">
              {[1, 2, 3].map(i => <Star key={i} className={i <= totalToday ? 'earned' : ''} />)}
            </div>
            <p>{totalToday >= 3 ? '目标达成，真棒！' : `三科共订正 ${totalToday} / 3 题`}</p>
          </div>
        </aside>
        <main className="study" key={subject}>
          <div className="banner">
            <h1>{section}</h1>
            <p>{description[section]}</p>
            {section === '历史错题' && pending.length > 0 &&
              <button className="primary" onClick={() => setReview(pending[0])}>
                <PencilLine size={18} />开始订正
              </button>}
          </div>
          {section === '历史错题' && <Mistakes items={items} onReview={setReview} />}
          {(section === '最近练习' || section === '近期考试') &&
            <Records key={section} subject={subject} section={section} items={items} onReview={setReview} />}
          {section === '每日总结' &&
            <Summary items={completedToday} onReview={setReview} onPractice={() => setSection('历史错题')} />}
        </main>
      </div>
      {profileOpen && (
        <Dialog title="个人信息" onClose={() => setProfileOpen(false)}>
          <p>{student.name} · {student.grade} · 体验账号</p>
          <p className="profile-note">当前展示示例题目。订正记录保存在本浏览器中，退出后仍会保留。</p>
          {error && <p role="alert">{error}</p>}
          <button className="primary" onClick={onLogout}><LogOut size={18} />退出登录</button>
        </Dialog>
      )}
      {review && <Review question={review} onCorrect={markCorrect} onClose={() => setReview(null)} />}
    </div>
  )
}

function loadCorrections() {
  const saved: Record<string, string> = {}
  for (const question of Object.values(questions).flat()) {
    const date = localStorage.getItem('xingya.solved.' + question.prompt)
    if (date) saved[question.prompt] = date
  }
  return saved
}
