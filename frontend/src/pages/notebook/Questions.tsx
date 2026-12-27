import { useState } from 'react'
import { CircleCheck, Clock, RefreshCw, Star, X } from 'lucide-react'
import { detail, labels, type Card, type Status } from '../../api/notebook'
import { Dialog } from '../../components/dialog'
import { QuestionFigure } from '../../components/QuestionFigure'
import { Markdown } from '../review/Markdown'
import { useResource, type Actions } from './useNotebook'

const icons = { pending: Clock, reviewing: RefreshCw, mastered: CircleCheck }
const date = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' })

/** 完整题干先由审核渲染器解析，再由卡片布局限制摘要高度。 */
export function Cards({ items, actions, cross, recent = false, loading }: {
  items: Card[]; actions: Actions; cross: boolean; recent?: boolean; loading: boolean
}) {
  return <div className="grid" aria-busy={loading}>
    {items.filter(item => !actions.removed.has(item.id)).map(item => <article key={item.id} className={'card ' + item.review_status}>
      <div className="between card-head">
        <div className="group">
          {cross && <span className="kind" data-subject={item.subject}>{item.subject}</span>}
          <Pill status={item.review_status} />
          {!recent && <Mark item={item} actions={actions} loading={loading} />}
        </div>
        <span className="meta">#{item.id}　<time dateTime={item.create_time}
          title={new Date(item.create_time).toLocaleString()}>{date.format(new Date(item.create_time))}</time></span>
      </div>
      <button type="button" className="delete-question" title="删除题目" aria-label={'删除题目 #' + item.id}
        disabled={actions.deleting.has(item.id)} onClick={() => actions.discard(item.id)}>
        <X size={13} strokeWidth={2.2} aria-hidden="true" />
      </button>
      <button className="open-card" disabled={actions.deleting.has(item.id)} aria-label={'查看题目 #' + item.id} onClick={() => openDetail(item)} />
      <div className="stem"><Markdown source={item.question_text} /></div>
      {item.svg && <Figure key={item.svg} svg={item.svg} />}
      <div className="foot"><div className="between">
        <Tags tags={item.tags} /><Stars value={item.difficulty_stars} />
      </div></div>
    </article>)}
  </div>
}

/** 将详情单独放在一条浏览器历史中，返回时保留原列表筛选、页码和位置。 */
function openDetail(item: Card) {
  const state = { ...history.state, notebookScroll: window.scrollY }
  history.replaceState(state, '')
  location.hash += (location.hash.includes('?') ? '&' : '?') + 'origin=' + item.origin_id + '&id=' + item.id
  history.replaceState({ ...state, fromCard: true, cardSubject: item.subject }, '')
}

/** 题目全文按双编号读取。仅本次打开首次主动展开答案时尝试推进待复习状态。 */
export function QuestionDialog({ id, origin, base, actions }: {
  id: number; origin: number; base: string; actions: Actions
}) {
  const [expanded, expand] = useState(false)
  const [seen, setSeen] = useState(false)
  const { data: item, loading, error } = useResource(String(id), actions,
    signal => detail(id, origin, signal))

  /** 直接打开详情链接时不把用户带离站点。 */
  function close() {
    if (history.state?.fromCard) history.back()
    else location.replace(base)
  }

  /** 展开动作只按当前详情的有效状态提交一次。 */
  function toggle() {
    expand(!expanded)
    if (seen || !item) return
    setSeen(true)
    if (item.review_status === 'pending') {
      void actions.change({ id, from_status: 'pending', to_status: 'reviewing' })
    }
  }

  if (actions.removed.has(id)) return <Dialog title={'题目 #' + id} onClose={close}>
    <p role="status">题目已删除</p>
  </Dialog>
  const subject = history.state?.cardSubject || new URLSearchParams(base.split('?')[1]).get('subject')
  return <Dialog title={(subject ? subject + ' · ' : '') + '题目 #' + id} onClose={close}>
    {!item && <LoadState error={error} retry={actions.refresh} />}
    {item && <>
      <div className="between detail-meta">
        <Pill status={item.review_status} /><Stars value={item.difficulty_stars} />
      </div>
      <div className="stem"><Markdown source={item.question_text} /></div>
      {item.svg && <Figure key={item.svg} svg={item.svg} />}
      <Tags tags={item.tags.split(/[,，]/).map(tag => tag.trim()).filter(Boolean)} />
      {expanded && <section className="answer">
        <h3>答案</h3><Markdown source={item.answer_text} />
        <h3>解析</h3><Markdown source={item.analysis} />
      </section>}
      <div className="actions">
        <button className="control" aria-expanded={expanded} disabled={loading || actions.busy}
          onClick={toggle}>{expanded ? '收起答案' : '查看答案'}</button>
        <Mark item={item} actions={actions} loading={loading} full />
      </div>
    </>}
    <Toast actions={actions} />
  </Dialog>
}

/** 同一份回执在模态窗口内外均可撤销。 */
export function Toast({ actions }: { actions: Actions }) {
  if (!actions.notice) return null
  const { message, undo } = actions.notice
  return <div className="toast" role="status">
    {message}{undo && <button disabled={actions.busy || actions.deleting.has(undo.id)} onClick={() => actions.change(undo, true)}>撤销</button>}
  </div>
}

/** 加载失败时提供显式重试。 */
export function LoadState({ error, retry }: { error?: string; retry: () => void }) {
  return <div className="empty" role="status">
    {error ? <>{error}<br /><button className="link" onClick={retry}>重试</button></> : '正在加载…'}
  </div>
}

/** 卡片与详情共用同一状态转换和防重入逻辑。 */
function Mark({ item, actions, full, loading }: {
  item: Pick<Card, 'id' | 'review_status'>; actions: Actions; full?: boolean; loading: boolean
}) {
  const mastered = item.review_status === 'mastered'
  const Icon = mastered ? RefreshCw : CircleCheck
  return <button className={full ? 'primary' : 'mark'} disabled={actions.busy || loading || actions.deleting.has(item.id)}
    onClick={() => actions.change({
      id: item.id, from_status: item.review_status, to_status: mastered ? 'pending' : 'mastered',
    })}>
    {!full && <Icon size={14} />}{mastered ? '再复习' : full ? '标为已掌握' : '标熟'}
  </button>
}

/** 用文字和图形共同标识状态。 */
function Pill({ status }: { status: Status }) {
  const Icon = icons[status]
  return <span className={'pill ' + status}><Icon size={14} />{labels[status]}</span>
}

/** 保留知识点原有顺序。 */
function Tags({ tags }: { tags: string[] }) {
  return <div className="tags">{tags.map((tag, i) => <span className="tag" key={i}>{tag}</span>)}</div>
}

/** 有有效难度时才显示五颗星。 */
function Stars({ value }: { value: number | null }) {
  return value && <span className="stars" role="img" aria-label={'难度 ' + value + ' 星'}>
    {[1, 2, 3, 4, 5].map(i => <Star key={i} size={14}
      className={i <= value ? 'lit' : ''} fill={i <= value ? 'currentColor' : 'none'} />)}
  </span>
}

/** 配图加载失败后折叠图位，节点卸载时释放 Blob URL。 */
function Figure({ svg }: { svg: string }) {
  const [failed, setFailed] = useState(false)
  return failed ? null : <div className="figure">
    <QuestionFigure svg={svg} hidden={false} onResult={url => setFailed(!url)} />
  </div>
}
