import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ArrowLeft, Copy, Expand, Image, Pencil, Save, Star, Tag } from 'lucide-react'
import { MissingQuestion, queryImage, queryQuestion, saveQuestion, type Fields, type Question } from '../../api/question'
import { Dialog } from '../../components/dialog'
import { Markdown } from './Markdown'
import './review.css'

type Props = { origin: number | null; dirty: RefObject<boolean> }
const labels = { question_text: '题目', answer_text: '答案', analysis: '解析', tags: '考查知识点' }
type Field = keyof Fields

/** 外层按路由重新挂载，每次重试独占一个可取消的请求代次。 */
export default function Review({ origin, dirty }: Props) {
  const [attempt, retry] = useState(0)
  const [item, setItem] = useState<Question>()
  const [error, fail] = useState('')
  useEffect(() => {
    if (origin === null) return
    const ctrl = new AbortController()
    queryQuestion(origin, ctrl.signal).then(question => {
      if (!ctrl.signal.aborted) setItem(question)
    }).catch(reason => {
      if (!ctrl.signal.aborted) fail(reason instanceof MissingQuestion ? '暂无识别结果' : '题目加载失败')
    })
    return () => ctrl.abort()
  }, [origin, attempt])

  if (item) return <Editor initial={item} dirty={dirty} />
  return (
    <main className="review">
      <Heading />
      <section className="review-panel review-state" role="status">
        <p>{origin === null ? '原图编号无效' : error || '正在加载题目…'}</p>
        <a className="review-lite" href="#upload">返回最近上传</a>
        {error && <button className="review-primary" onClick={() => { fail(''); retry(attempt + 1) }}>重试</button>}
      </section>
    </main>
  )
}

/** 编号和难度只读，未识别难度时不推断星级。 */
function Heading({ item }: { item?: Question }) {
  const [copy, setCopy] = useState('')
  return (
    <div className="review-heading">
      <a className="review-icon" href="#upload" title="返回最近上传" aria-label="返回最近上传">
        <ArrowLeft size={20} />
      </a>
      <h1>错题审核</h1>
      {item && <>
        <button className="review-id" title="复制题目 ID" onClick={async () => {
          try {
            await navigator.clipboard.writeText(String(item.id))
            setCopy('已复制')
          } catch {
            setCopy('请手动复制')
          }
        }}>
          题目 ID <b>{item.id}</b><Copy size={14} />{copy}
        </button>
        {item.difficulty_stars === null ? <span className="review-muted">难度未标注</span> : (
          <div className="review-stars" role="img" aria-label={'难度 ' + item.difficulty_stars + ' 星'}>
            {[1, 2, 3, 4, 5].map(n =>
              <Star key={n} size={22} strokeWidth={1.8} className={n <= item.difficulty_stars! ? 'filled' : ''} />
            )}
          </div>
        )}
      </>}
    </div>
  )
}

/** 原始输入是保存和预览的唯一来源，各区单独保留进入编辑时的快照。 */
function Editor({ initial, dirty }: { initial: Question; dirty: RefObject<boolean> }) {
  const [saved, setSaved] = useState(initial)
  const [draft, setDraft] = useState(initial)
  const [snapshots, setSnapshots] = useState<Partial<Fields>>({})
  const [viewing, view] = useState(false)
  const [saving, setSaving] = useState(false)
  const [notice, notify] = useState('')
  const writing = useRef<AbortController | null>(null)
  const changed = (Object.keys(labels) as Field[]).some(field => draft[field] !== saved[field])

  useLayoutEffect(() => {
    dirty.current = changed || saving
    /** 刷新或关闭窗口时交给浏览器确认。 */
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = true
    }
    if (dirty.current) window.addEventListener('beforeunload', warn)
    return () => {
      dirty.current = false
      window.removeEventListener('beforeunload', warn)
    }
  }, [dirty, changed, saving])
  useLayoutEffect(() => () => writing.current?.abort(), [])

  /** 锁定整次提交，失败保留全部编辑状态及取消快照。 */
  async function save() {
    if (writing.current) return
    const ctrl = new AbortController()
    writing.current = ctrl
    setSaving(true)
    notify('')
    const next = { ...draft, tags: splitTags(draft.tags).join(',') }
    try {
      await saveQuestion(next, ctrl.signal)
      if (ctrl.signal.aborted) return
      setDraft(next)
      setSaved(next)
      setSnapshots({})
      notify('已保存')
    } catch (reason) {
      if (!ctrl.signal.aborted) notify(reason instanceof MissingQuestion
        ? '暂无识别结果，修改已保留，请重试。' : '保存失败，修改已保留，请重试。')
    } finally {
      if (!ctrl.signal.aborted) {
        writing.current = null
        setSaving(false)
      }
    }
  }

  /** 共用编辑、应用、取消操作，允许同时修改多个区。 */
  function controls(field: Field) {
    const snapshot = snapshots[field]
    return {
      editing: snapshot !== undefined,
      value: draft[field],
      /** 输入直接更新草稿，清除旧回执。 */
      change(value: string) {
        notify('')
        setDraft(current => ({ ...current, [field]: value }))
      },
      actions: snapshot === undefined ? (
        <button className="review-lite" aria-label={'编辑' + labels[field]} onClick={() =>
          setSnapshots({ ...snapshots, [field]: draft[field] })}>
          <Pencil size={16} />{field !== 'tags' && '编辑'}
        </button>
      ) : (
        <div className="review-actions">
          <button className="review-lite" onClick={() => {
            setDraft({ ...draft, [field]: snapshot })
            setSnapshots({ ...snapshots, [field]: undefined })
            notify('')
          }}>取消</button>
          <button className="review-link" onClick={() => setSnapshots({ ...snapshots, [field]: undefined })}>
            应用修改
          </button>
        </div>
      ),
    }
  }

  const tags = controls('tags')
  return (
    <main className="review">
      <div className="review-bar">
        <Heading item={draft} />
        <div className="review-actions">
          <span className={notice && notice !== '已保存' ? 'review-error' : 'review-muted'} role="status">
            {notice || (changed && '未保存')}
          </span>
          <button className="review-outline" onClick={() => view(true)}><Image size={17} />查看原图</button>
          <button className="review-primary" disabled={saving} onClick={save}>
            <Save size={17} />{saving ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
      <fieldset disabled={saving}>
        <div className="review-tags">
          <div><Tag size={17} />考查知识点</div>
          {splitTags(tags.value).map((tag, index) => <span key={index}>{tag}</span>)}
          {tags.actions}
          {tags.editing && <input autoFocus spellCheck={false} autoComplete="off" aria-label="考查知识点"
            value={tags.value} onChange={e => tags.change(e.target.value)} placeholder="用中文或英文逗号分隔知识点" />}
        </div>
        <div className="review-columns">
          <div className="review-left">
            <Panel field="question_text" {...controls('question_text')}>
              <div className="review-source">
                <span className="review-muted">原图 #{draft.origin_id}</span>
                <button className="review-link" onClick={() => view(true)}><Expand size={15} />对照原图</button>
              </div>
            </Panel>
            <section className="review-panel">
              <div className="panel-heading"><h2>配图</h2></div>
              {draft.svg
                ? <QuestionFigure key={draft.origin_id} svg={draft.svg} />
                : <p className="review-muted">暂无配图</p>}
            </section>
            <Panel field="answer_text" {...controls('answer_text')} />
          </div>
          <Panel field="analysis" {...controls('analysis')} />
        </div>
      </fieldset>
      {viewing && <Original item={draft} close={() => view(false)} />}
    </main>
  )
}

/** 保留知识点顺序和重复项，仅过滤空项。 */
function splitTags(value: string) {
  return value.split(/[,，]/).map(tag => tag.trim()).filter(Boolean)
}

type PanelProps = {
  field: Exclude<Field, 'tags'>
  editing: boolean
  value: string
  change: (value: string) => void
  actions: React.ReactNode
  children?: React.ReactNode
}

/** 三个正文区使用相同的原文编辑和实时预览。 */
function Panel({ field, editing, value, change, actions, children }: PanelProps) {
  const input = useRef<HTMLTextAreaElement>(null)
  /** 用公式定界符包裹选区，无选区时把光标留在公式中。 */
  function insert(delimiter: string) {
    const area = input.current!
    const { selectionStart: start, selectionEnd: end } = area
    const selection = area.value.slice(start, end)
    area.setRangeText(delimiter + selection + delimiter, start, end)
    change(area.value)
    area.focus()
    area.setSelectionRange(start + delimiter.length, end + delimiter.length)
  }

  return (
    <section className={'review-panel ' + field}>
      <div className="panel-heading"><h2>{labels[field]}</h2>{actions}</div>
      {editing && <>
        <textarea ref={input} autoFocus spellCheck={false} autoComplete="off" aria-label={labels[field] + '原文'}
          rows={field === 'answer_text' ? 4 : 8} value={value} onChange={e => change(e.target.value)} />
        <div className="formula-tools">
          <button className="review-link" onClick={() => insert('$')}>插入行内公式</button>
          <button className="review-link" onClick={() => insert('$$')}>插入独立公式</button>
          <span className="review-muted">实时预览</span>
        </div>
      </>}
      <div className="review-preview"><Markdown source={value} /></div>
      {children}
    </section>
  )
}

/** 只在隔离的图片中加载本题配图，成功解码前不占版面。 */
function QuestionFigure({ svg }: { svg: string }) {
  const ref = useRef<HTMLImageElement>(null)
  const [failed, setFailed] = useState(false)
  useLayoutEffect(() => {
    if (failed) return
    const image = ref.current!
    // 独立 XML 图片需要 SVG 命名空间；仅为缺省的历史裸图补上声明。
    const source = svg.replace(/^<svg(?=\s|>)(?![^>]*\sxmlns\s*=)/, '<svg xmlns="http://www.w3.org/2000/svg"')
    const url = URL.createObjectURL(new Blob([source], { type: 'image/svg+xml' }))
    image.hidden = true
    image.onload = () => { image.hidden = false }
    image.onerror = () => setFailed(true)
    image.src = url
    return () => {
      image.onload = image.onerror = null
      image.removeAttribute('src')
      URL.revokeObjectURL(url)
    }
  }, [svg, failed])
  if (failed) return <p className="review-muted" role="status">配图暂不可用</p>
  return <img ref={ref} className="review-figure" alt="题目配图" hidden />
}

/** 弹窗独占 Blob URL，关闭或切题时废弃请求并释放图片。 */
function Original({ item, close }: { item: Question; close: () => void }) {
  const [url, setUrl] = useState('')
  const [message, say] = useState('正在加载原图…')
  const [zoom, enlarge] = useState(false)
  useEffect(() => {
    const ctrl = new AbortController()
    let objectUrl: string | undefined
    queryImage(item.origin_id, ctrl.signal).then(blob => {
      if (ctrl.signal.aborted) return
      objectUrl = URL.createObjectURL(blob)
      setUrl(objectUrl)
    }).catch(reason => {
      if (!ctrl.signal.aborted) say(reason instanceof MissingQuestion ? '原图已删除' : '原图暂不可用')
    })
    return () => {
      ctrl.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [item.origin_id])

  return (
    <Dialog title={'上传原图 #' + item.origin_id + ' · 题目 ID ' + item.id} onClose={close}>
      <div className="review-original">
        {url ? <button aria-label={zoom ? '适应窗口' : '放大原图'} aria-pressed={zoom} onClick={() => enlarge(!zoom)}>
          <img alt="上传原图" src={url} onError={() => { setUrl(''); say('原图暂不可用') }} />
        </button> : <p role="status">{message}</p>}
      </div>
      <h3>题目</h3>
      <Markdown source={item.question_text} />
    </Dialog>
  )
}
