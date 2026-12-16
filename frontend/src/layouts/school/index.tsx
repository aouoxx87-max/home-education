import { useState } from 'react'
import {
  BookOpen, BookX, Calculator, ChevronDown, ChevronRight, ClipboardCheck,
  Languages, LogOut, NotebookPen, PieChart, Star,
} from 'lucide-react'
import type { Student } from '../../api/session'
import { Dialog } from '../../components/dialog'
import { subjects, type Question, type Subject } from '../../features/study/lessons'
import { ReviewDialog } from '../../features/study/ReviewDialog'
import { useStudy } from '../../features/study/useStudy'
import { DailySummaryPage } from '../../pages/daily-summary'
import { ExamsPage } from '../../pages/exams'
import { MistakesPage } from '../../pages/mistakes'
import { PracticePage } from '../../pages/practice'
import './school.css'
import '../../features/study/study.css'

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

export function SchoolLayout({ student, onLogout, error }: Props) {
  const [subject, setSubject] = useState<Subject>('数学')
  const [section, setSection] = useState<Section>('历史错题')
  const [profileOpen, setProfileOpen] = useState(false)
  const [review, setReview] = useState<Question | null>(null)
  const { items, totalToday, completedToday, markCorrect } = useStudy(subject)
  const listProps = { subject, items, onReview: setReview }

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
          {section === '历史错题' && <MistakesPage {...listProps} studentName={student.name} />}
          {section === '最近练习' && <PracticePage {...listProps} />}
          {section === '近期考试' && <ExamsPage {...listProps} />}
          {section === '每日总结' && (
            <DailySummaryPage subject={subject} items={completedToday} onReview={setReview}
              onPractice={() => setSection('历史错题')} />
          )}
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
      {review && <ReviewDialog question={review} onCorrect={markCorrect} onClose={() => setReview(null)} />}
    </div>
  )
}
