import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react'
import { BookOpen, ChartColumn, CirclePlus, ClipboardCheck } from 'lucide-react'
import brand from './wordmark.svg?inline'
import { Upload } from '../pages/upload/Upload'

const Notebook = lazy(() => import('../pages/notebook/Notebook'))
const Multi = lazy(() => import('../pages/multi/Multi'))
const Review = lazy(() => import('../pages/review/Review'))

const pages = [
  { hash: '#upload', title: '上传错题', icon: CirclePlus },
  { hash: '#mistakes', title: '错题本', icon: BookOpen },
  { hash: '#practice', title: '智能分析', icon: ClipboardCheck },
  { hash: '#summary', title: '家长总结', icon: ChartColumn },
] as const

/** 审核链接可直接刷新，畸形编号停留在审核页，不回退到其他题。 */
function reviewOrigin(hash: string) {
  if (hash !== '#review' && !hash.startsWith('#review?')) return undefined
  const raw = /^#review\?origin_id=([1-9][0-9]*)$/.exec(hash)?.[1]
  return Number.isSafeInteger(Number(raw)) ? Number(raw) : null
}

/** 用已有哈希导航承载审核页，历史记录只保留列表位置。 */
export function App() {
  const [hash, setHash] = useState(location.hash)
  const page = hash.startsWith('#mistakes?') || hash.startsWith('#notebook/detail') ? pages[1] : pages.find(page => page.hash === hash) ?? pages[0]
  const origin = reviewOrigin(hash)
  const multi = hash === '#multi' || hash.startsWith('#multi?')
  const parent = Number(/^#multi\?id=([1-9][0-9]*)$/.exec(hash)?.[1])
  const dirty = useRef(false)
  const scroll = useRef<number>(history.state?.uploadScroll ?? 0)

  /** 进入前同时保存返回位置，刷新审核页后也能恢复。 */
  function openReview(id: number, split = false) {
    scroll.current = window.scrollY
    const state = { uploadScroll: scroll.current }
    history.replaceState(state, '')
    history.pushState(state, '', (split ? '#multi?id=' : '#review?origin_id=') + id)
    setHash(location.hash)
    window.scrollTo(0, 0)
  }

  useLayoutEffect(() => {
    history.scrollRestoration = 'manual'
    /** 菜单、返回、地址栏切题与浏览器历史导航使用同一离开保护。 */
    function navigate() {
      const next = location.hash
      if (next === hash) return
      if (dirty.current && !window.confirm('有未保存的修改，确定放弃并离开吗？')) {
        history.pushState({ uploadScroll: scroll.current }, '', hash)
        return
      }
      scroll.current = history.state?.uploadScroll ?? (origin !== undefined || multi ? scroll.current : 0)
      setHash(next)
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [hash, origin, multi])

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
      {multi ? (
        <Suspense fallback={<main className="unavailable">正在加载多题截图…</main>}>
          <Multi key={hash} parent={Number.isSafeInteger(parent) ? parent : null} />
        </Suspense>
      ) : origin !== undefined ? (
        <Suspense fallback={<main className="unavailable">正在加载审核页…</main>}>
          <Review key={hash} origin={origin} dirty={dirty} />
        </Suspense>
      ) : page.hash === '#mistakes' ? (
        <Suspense fallback={<main className="unavailable">正在加载错题本…</main>}>
          <Notebook hash={hash} />
        </Suspense>
      ) : page.hash === '#upload' ? (
        <Upload openReview={openReview} scroll={scroll.current} />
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
