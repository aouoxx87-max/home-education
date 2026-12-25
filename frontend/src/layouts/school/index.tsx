import { useState, useEffect, useRef } from 'react'
import {
  BookX,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  LogOut,
  NotebookPen,
  PieChart,
  Star,
  UsersRound,
} from 'lucide-react'
import type { Student } from '../../api/session'
import { Dialog } from '../../components/dialog'
import { countToday } from '../../features/study/corrections'
import type { Section } from '../../features/study/lessons'
import { StudyContent } from '../../features/study/StudyContent'
import { History, type HistoryMemory } from '../../pages/math/History'
import { Learning } from '../../pages/math/Learning'
import '../../pages/math/math.css'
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

interface Props {
  student: Student
  onLogout: () => void
  onExpired: () => void
  error: string
}

export function SchoolLayout({ student, onLogout, onExpired, error }: Props) {
  const [subject, setSubject] = useState<Subject | null>(subjects[0])
  const [section, setSection] = useState<Section>('mistakes')
  const [profileOpen, setProfileOpen] = useState(false)
  const [totalToday, setTotalToday] = useState(countToday)

  const [route, routeTo] = useState(location.hash.slice(1))
  const memory = useRef<HistoryMemory>({ status: 'all', topic: '', pages: 1, y: 0, notice: '' })
  useEffect(() => {
    const handle = () => {
      routeTo(location.hash.slice(1))
      if (location.hash.startsWith('#math')) {
        setSubject(subjects[0])
        setSection('mistakes')
      }
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', handle)
    return () => window.removeEventListener('hashchange', handle)
  }, [])
  const mathHome = subject?.id === 'math' && section === 'mistakes'
  const question = mathHome && /^math\/question\/([0-9a-f]{32})$/.exec(route)
  const paper = mathHome && /^math\/paper\/([0-9a-f]{32})$/.exec(route)
  if (question)
    return (
      <div className="math-v1">
        <Learning
          key={question[1]}
          id={question[1]}
          onCorrect={() => {
            if (memory.current.status === 'pending')
              memory.current.notice = '刚才的题已订正，已移出待订正筛选。'
          }}
        />
      </div>
    )
  if (mathHome && (paper || route === 'math/upload'))
    return (
      <div className="math-v1">
        <Papers
          key={route}
          id={paper ? paper[1] : undefined}
          onExpired={onExpired}
          done={(n, e) => {
            Object.assign(memory.current, {
              notice: `新增 ${n} 道历史错题，${e} 道已收录。`,
              status: 'all',
              topic: '',
              pages: 1,
              y: 0,
            })
            location.hash = 'math'
          }}
        />
      </div>
    )
  function openSubject(item: Subject, page: Section) {
    history.replaceState(null, '', location.pathname + location.search)
    routeTo('')
    setSubject(item)
    setSection(page)
  }

  return (
    <div className={mathHome ? 'school math-v1' : 'school'}>
      <header>
        <div className="header-inner">
          <img className="wordmark" src="/wordmark.svg" alt="星芽学园" />
          <nav aria-label="学科与家长总结" className="subjects">
            {subjects.map((item) => {
              const { name, icon: Icon } = item
              return (
                <button
                  key={item.id}
                  data-subject={item.id}
                  aria-current={item === subject}
                  onClick={() => openSubject(item, 'mistakes')}
                >
                  <Icon />
                  {name}
                </button>
              )
            })}
            <button className="parent-tab" aria-current={subject === null} onClick={() => setSubject(null)}>
              <UsersRound />
              家长总结
            </button>
          </nav>
          <button className="profile" onClick={() => setProfileOpen(true)} aria-label="个人信息">
            <img src="/star.svg" alt="" /> <span>{student.name}</span>
            <ChevronDown size={17} />
          </button>
        </div>
      </header>
      {mathHome ? (
        <History memory={memory.current} onExpired={onExpired} more={setSection} />
      ) : subject ? (
        <div className="workspace">
          <aside>
            <nav aria-label={subject.name + '学习菜单'} className="sections paper">
              {[...sections, summary].map(({ id, name, icon: Icon }) => (
                <button key={name} aria-current={id === section} onClick={() => setSection(id)}>
                  <Icon />
                  {name}
                  <ChevronRight className="chevron" size={17} />
                </button>
              ))}
            </nav>
            <div className="goal paper">
              <h2>今日目标</h2>
              <div className="stars" aria-hidden="true">
                {[1, 2, 3].map((i) => (
                  <Star key={i} className={i <= totalToday ? 'earned' : ''} />
                ))}
              </div>
              <p>{totalToday >= 3 ? '目标达成，真棒！' : `三科共订正 ${totalToday} / 3 题`}</p>
            </div>
          </aside>
          <main className="study">
            {
              <StudyContent
                key={`${subject.id}/${section}`}
                subject={subject.id}
                section={section}
                Page={subject.pages[section]}
                studentName={student.name}
                onPractice={() => setSection('mistakes')}
                onCorrect={() => setTotalToday(countToday())}
                onExpired={onExpired}
              />
            }
          </main>
        </div>
      ) : (
        <ParentSummaryPage
          studentName={student.name}
          onViewSummary={(item) => openSubject(item, 'daily-summary')}
        />
      )}
      {profileOpen && (
        <Dialog title="个人信息" onClose={() => setProfileOpen(false)}>
          <p>
            {student.name} · {student.grade} · 体验账号
          </p>
          <p className="profile-note">数学错题截图由所有已登录用户共享。历史试卷、错题和作答记录仍按浏览器的试卷库隔离。</p>
          {error && <p role="alert">{error}</p>}
          <button className="primary" onClick={onLogout}>
            <LogOut size={18} />
            退出登录
          </button>
        </Dialog>
      )}
    </div>
  )
}
