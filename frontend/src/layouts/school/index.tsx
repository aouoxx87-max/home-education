import { useState } from 'react'
import { BookX, ChevronDown, ChevronRight, ClipboardCheck, CloudUpload, LogOut, NotebookPen, PieChart, Star, UsersRound } from 'lucide-react'
import type { Student } from '../../api/session'
import { Dialog } from '../../components/dialog'
import { countToday } from '../../features/study/corrections'
import type { Section } from '../../features/study/lessons'
import { StudyContent } from '../../features/study/StudyContent'
import { Papers } from '../../pages/math/papers'
import { ParentSummaryPage } from '../../pages/parent-summary'
import { subjects, type Subject } from '../../pages/subjects'
import './school.css'

const sections = [
  { id: 'mistakes', name: '历史错题', icon: BookX },
  { id: 'practice', name: '最近练习', icon: NotebookPen },
  { id: 'exams', name: '近期考试', icon: ClipboardCheck },
] as const
const summary = { id: 'daily-summary', name: '每日总结', icon: PieChart } as const
const upload = { id: 'papers', name: '错题上传', icon: CloudUpload } as const

interface Props {
  student: Student
  onLogout: () => void
  onExpired: () => void
  error: string
}

export function SchoolLayout({ student, onLogout, onExpired, error }: Props) {
  const [subject, setSubject] = useState<Subject | null>(subjects[0])
  const [section, setSection] = useState<Section | 'papers'>('mistakes')
  const [profileOpen, setProfileOpen] = useState(false)
  const [totalToday, setTotalToday] = useState(countToday)

  function openSubject(item: Subject, page: Section) {
    setSubject(item)
    setSection(page)
  }

  return (
    <div className={section === 'papers' && subject ? 'school with-papers' : 'school'}>
      <header>
        <div className="header-inner">
          <img className="wordmark" src="/wordmark.svg" alt="星芽学园" />
          <nav aria-label="学科与家长总结" className="subjects">
            {subjects.map(item => {
              const { name, icon: Icon } = item
              return (
                <button key={item.id} data-subject={item.id} aria-current={item === subject}
                  onClick={() => openSubject(item, 'mistakes')}>
                  <Icon />{name}
                </button>
              )
            })}
            <button className="parent-tab" aria-current={subject === null} onClick={() => setSubject(null)}>
              <UsersRound />家长总结
            </button>
          </nav>
          <button className="profile" onClick={() => setProfileOpen(true)} aria-label="个人信息">
            <img src="/star.svg" alt="" /> <span>{student.name}</span><ChevronDown size={17} />
          </button>
        </div>
      </header>
      {subject ? (
        <div className="workspace">
          <aside>
            <nav aria-label={subject.name + '学习菜单'} className="sections paper">
              {[...sections, subject.id === 'math' ? upload : summary].map(({ id, name, icon: Icon }) => (
                <button key={name} aria-current={id === section} onClick={() => setSection(id)}>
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
          <main className="study">
            {section === 'papers' ? <Papers onExpired={onExpired} /> : <StudyContent
              key={`${subject.id}/${section}`}
              subject={subject.id}
              section={section}
              Page={subject.pages[section]}
              studentName={student.name}
              onPractice={() => setSection('mistakes')}
              onCorrect={() => setTotalToday(countToday())}
              onExpired={onExpired}
            />}
          </main>
        </div>
      ) : (
        <ParentSummaryPage studentName={student.name} onViewSummary={item => openSubject(item, 'daily-summary')} />
      )}
      {profileOpen && (
        <Dialog title="个人信息" onClose={() => setProfileOpen(false)}>
          <p>{student.name} · {student.grade} · 体验账号</p>
          <p className="profile-note">当前展示示例题目。订正记录保存在本浏览器中，退出后仍会保留。</p>
          {error && <p role="alert">{error}</p>}
          <button className="primary" onClick={onLogout}><LogOut size={18} />退出登录</button>
        </Dialog>
      )}
    </div>
  )
}
