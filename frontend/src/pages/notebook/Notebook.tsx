import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowLeft, ChevronDown, ChevronRight, FlaskConical, History, Plus, Search, Sigma, SlidersHorizontal,
} from 'lucide-react'
import { labels, overview, questions, type Counts, type Subject } from '../../api/notebook'
import { Cards, LoadState, Toast } from './Questions'
import { useResource, useReview, type Actions } from './useNotebook'
import './notebook.css'
import { DetailPage } from './DetailPage'

const initial = { keyword: '', tag: '', difficulty: '', review_status: '', sort: 'latest', page: 1, filters: false }
const pageSize = 12
const tabs = Object.entries({ '': '全部', ...labels })
const add = <a className="primary" href="#upload"><Plus size={18} />添加错题</a>
const subjects = ['数学', '语文', '英语', '科学']

/** 总览、列表和独立详情共享复习及删除回执。 */
export default function Notebook({ hash }: { hash: string }) {
  const [route, query] = hash.split('?')
  const params = new URLSearchParams(query)
  const subject = params.get('subject')
  const actions = useReview()
  return <main className="notebook">
    {route === '#notebook/detail' ? <DetailPage key={hash} params={params} actions={actions} /> :
      subject === null ? <Overview actions={actions} /> : <List key={hash} subject={subject} actions={actions} />}
    <Toast actions={actions} />
  </main>
}

/** 返回优先定位原卡，其次找同页相邻题，删空末页后使用前一页最后一题。 */
function usePosition(ready: boolean) {
  const saved = useRef(history.state)
  useLayoutEffect(() => {
    if (!ready) return
    const anchor = saved.current?.anchor
    if (anchor) {
      const cards = [...document.querySelectorAll<HTMLElement>('.notebook [data-question]')]
      const neighbor = [anchor.id, anchor.next, anchor.previous]
        .map(id => cards.find(card => card.dataset.question === String(id))).find(Boolean)
      const earlier = history.state?.notebookFilters?.page < saved.current.notebookFilters?.page
      const target = neighbor ?? cards[earlier ? cards.length - 1 : Math.min(anchor.index, cards.length - 1)]
      if (target) {
        target.querySelector<HTMLButtonElement>('.open-card')?.focus({ preventScroll: true })
        window.scrollBy(0, target.getBoundingClientRect().top - anchor.offset)
      }
      history.replaceState({ ...history.state, anchor: undefined, notebookScroll: window.scrollY }, '')
    } else if (saved.current?.notebookScroll !== undefined) window.scrollTo(0, saved.current.notebookScroll)
    saved.current = undefined
    /** 记录滚动位置，跳转到其他历史记录后不再写入。 */
    function remember() {
      if (location.hash.startsWith('#mistakes') && !document.querySelector('.notebook dialog')) {
        history.replaceState({ ...history.state, notebookScroll: window.scrollY }, '')
      }
    }
    window.addEventListener('scrollend', remember)
    return () => window.removeEventListener('scrollend', remember)
  }, [ready])
}

/** 按原型中的常用学科顺序展示真实分组，其他学科按收录顺序追加。 */
function Overview({ actions }: { actions: Actions }) {
  const { data, loading, error } = useResource('overview', actions, overview)
  usePosition(!!data)
  const counts = data?.counts
  const sorted = data?.subjects.slice().sort((a, b) => rank(a.subject) - rank(b.subject))
  return <>
    <div className="hero">
      <div>
        <h1>我的错题本</h1>
        {counts && <div className="descr">共收录 <b>{counts.total}</b> 道错题，待复习 <b>{counts.pending}</b> 道，
          复习中 <b>{counts.reviewing}</b> 道，已掌握 <b>{counts.mastered}</b> 道，掌握率 <b>{rate(counts)}</b></div>}
      </div>
      {add}
    </div>
    {!data ? <LoadState error={error} retry={actions.refresh} /> : <>
      <div className="subjects">{sorted?.map(item => <SubjectCard key={item.subject} item={item} />)}</div>
      <div className="heading">
        <div className="row"><History size={21} /><h2>最近收录</h2></div>
        <a className="link" href="#mistakes?subject=">查看全部<ChevronRight size={18} /></a>
      </div>
      {data.recent.length ? <Cards items={data.recent} actions={actions} loading={loading} recent cross /> :
        <div className="empty">还没有收录错题，上传并完成题目识别后会自动收录。</div>}
    </>}
  </>
}

/** 常用学科之外保持服务端次序。 */
function rank(name: string) {
  const index = subjects.indexOf(name)
  return index < 0 ? subjects.length : index
}

/** 空集合按零计算，百分比显示到整数。 */
function rate({ mastered, total }: Counts) {
  return (total ? Math.round(mastered * 100 / total) : 0) + '%'
}

/** 按学科名称进入独立的筛选历史。 */
function SubjectCard({ item }: { item: Subject }) {
  const name = item.subject
  const sign = { 数学: <Sigma />, 语文: '文', 英语: 'Aa', 科学: <FlaskConical /> }
  return <a className="subject" data-subject={name} href={'#mistakes?subject=' + encodeURIComponent(name)}>
    <span className="subjectTop">
      <span className="tile">{Object.hasOwn(sign, name) ? sign[name as keyof typeof sign] : Array.from(name)[0]}</span>
      <span><strong>{name}</strong><small>小学 · {item.total} 道错题</small></span>
      <ChevronRight size={18} />
    </span>
    <span className="between progress">
      <span>待复习 {item.pending} · 复习中 {item.reviewing}</span>
      <b>已掌握 {item.mastered}/{item.total} · {rate(item)}</b>
    </span>
    <span className="track"><i style={{ width: rate(item) }} /></span>
  </a>
}

/** 单科及跨科共用筛选、全量页签和分页，历史项仅在本机保存条件。 */
function List({ subject, actions }: { subject: string; actions: Actions }) {
  const [form, setForm] = useState<typeof initial>(() => history.state?.notebookFilters ?? initial)
  const [keyword, setKeyword] = useState(form.keyword)
  const { difficulty, tag, review_status, sort, page, filters } = form
  const params = new URLSearchParams({ subject, keyword: keyword.trim(), sort, page: String(page), page_size: String(pageSize) })
  if (difficulty) params.set('difficulty', difficulty)
  if (tag) params.set('tag', tag)
  if (review_status) params.set('review_status', review_status)
  const query = params.toString()
  const { data, loading, error } = useResource(query, actions, signal => questions(query, signal))
  const pages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1
  usePosition(!!data && page <= pages)
  const active = Number(!!difficulty) + Number(!!tag)
  const [scope, setScope] = useState<{ tags: string[]; total: number }>()

  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(form.keyword), 250)
    return () => window.clearTimeout(timer)
  }, [form.keyword])

  useLayoutEffect(() => {
    history.replaceState({ ...history.state, notebookFilters: form }, '')
  }, [form])

  useLayoutEffect(() => {
    if (!data) return
    setScope({ tags: data.tags, total: data.scope_total })
    if (page > pages) setForm(current => ({ ...current, page: pages }))
  }, [page, pages, data])

  /** 改筛选总是回第一页，翻页则回到题卡顶部。 */
  function update(patch: Partial<typeof initial>) {
    setForm({ ...form, page: 1, ...patch })
    if (patch.page) window.scrollTo(0, 0)
  }

  /** 重置所有约束及待生效的输入。 */
  function clear() {
    setKeyword('')
    setForm(initial)
  }

  const count = error ? undefined : data?.scope_total ?? scope?.total
  const tags = data?.tags ?? scope?.tags ?? []
  return <>
    <div className="hero">
      <div className="row">
        <a className="back" href="#mistakes" aria-label="返回学科总览"><ArrowLeft size={18} /></a>
        <div>
          <h1>{subject || '全部错题'}</h1>
          <div className="descr">小学 · {subject || '全部科目'}{count !== undefined && ' · 共 ' + count + ' 道错题'}</div>
        </div>
      </div>
      {add}
    </div>
    <div className="actions">
      <label className="field"><Search size={18} />
        <input type="search" autoComplete="off" aria-label="搜索题目或知识点" placeholder="搜索题目或知识点"
          value={form.keyword} onChange={event => update({ keyword: event.target.value })} />
      </label>
      <button className={'control' + (filters || active ? ' selected' : '')} aria-expanded={filters}
        onClick={() => setForm({ ...form, filters: !filters })}>
        <SlidersHorizontal size={18} />筛选条件{active > 0 && ' (' + active + ')'}
      </button>
      <label className="sort">
        <select aria-label="排序" value={sort} onChange={event => update({ sort: event.target.value })}>
          <option value="latest">最新收录</option><option value="earliest">最早收录</option>
          <option value="difficulty">难度从高到低</option>
        </select><ChevronDown size={16} />
      </label>
    </div>
    {filters && <div className="filters">
      <label>知识点　<select value={tag} onChange={event => update({ tag: event.target.value })}>
        <option value="">全部知识点</option>
        {tag && !tags.includes(tag) && <option>{tag}</option>}
        {tags.map(value => <option key={value}>{value}</option>)}
      </select></label>
      <label>难度　<select value={difficulty} onChange={event => update({ difficulty: event.target.value })}>
        <option value="">全部难度</option>
        {[1, 2, 3, 4, 5].map(value => <option key={value} value={value}>{value} 星</option>)}
      </select></label>
      <button className="link" onClick={clear}>清空筛选</button>
    </div>}
    <div className="tabs">
      {tabs.map(([key, label]) => <button key={key} aria-pressed={review_status === key}
        onClick={() => update({ review_status: key })}>{label}
        <small>{data ? data.counts[(key || 'total') as keyof Counts] : '…'}</small>
      </button>)}
      <span className="meta" aria-live="polite">{data && '显示 ' + data.total + ' 道'}</span>
    </div>
    {!data ? <LoadState error={error} retry={actions.refresh} /> :
      data.total === 0 ? <div className="empty">{count === 0 ? '还没有收录错题' : <>
        没有符合条件的错题<br /><button onClick={clear} className="link">查看全部题目</button>
      </>}</div> : <>
        <Cards items={data.items} actions={actions} cross={!subject} loading={loading} />
        {pages > 1 && <div className="pagination">
          <button className="control" disabled={page <= 1} onClick={() => update({ page: page - 1 })}>上一页</button>
          <span>第 {page} / {pages} 页</span>
          <button className="control" disabled={page >= pages} onClick={() => update({ page: page + 1 })}>下一页</button>
        </div>}
      </>}
  </>
}
