import { useEffect, useState } from 'react'
import { BookOpen, ChartColumn, CirclePlus, ClipboardCheck } from 'lucide-react'
import brand from './wordmark.svg?inline'
import { Upload } from '../pages/upload/Upload'

const pages = [
  { hash: '#upload', title: '上传错题', icon: CirclePlus },
  { hash: '#mistakes', title: '错题本', icon: BookOpen },
  { hash: '#practice', title: '练习与考试', icon: ClipboardCheck },
  { hash: '#summary', title: '家长总结', icon: ChartColumn },
] as const

function currentPage() {
  return pages.find((page) => page.hash === location.hash) ?? pages[0]
}

export function App() {
  const [page, setPage] = useState(currentPage)
  useEffect(() => {
    function navigate() {
      setPage(currentPage())
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [])

  return (
    <>
      <link rel="icon" href={brand} />
      <header>
        <div className="top-bar">
          <a href="#upload" className="brand">
            <img src={brand} alt="" />
            笑笑错题本
          </a>
          <nav aria-label="主菜单">
            {pages.map(({ hash, title, icon: Icon }) => (
              <a key={hash} href={hash} aria-current={page.hash === hash ? 'page' : undefined}>
                <Icon size={18} />
                {title}
              </a>
            ))}
          </nav>
        </div>
      </header>
      {page.hash === '#upload' ? (
        <Upload />
      ) : (
        <main className="unavailable">
          <page.icon size={32} />
          <h1>{page.title}</h1>
          <p>暂未开放</p>
        </main>
      )}
    </>
  )
}
