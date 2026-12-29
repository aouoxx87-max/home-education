import { chargedRetry } from '../../api/request'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  CircleX,
  FileText,
  Layers,
  LoaderCircle,
  ScanText,
  CloudUpload,
  Expand,
  Image,
  Info,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react'
import { useRecent } from './useRecent'
import { saveOriginal, UnconfirmedUpload, type Original, type UploadType } from '../../api/upload'
import { Dialog } from '../../components/dialog'
import { validate } from './validate'
import './upload.css'

const urls = new WeakMap<File, { url: string; refs: number }>()
/** 多处预览共享原图 URL，最后一个使用者卸载时释放。 */
function Screenshot({ file, alt, className }: { file: File; alt: string; className?: string }) {
  const ref = useRef<HTMLImageElement>(null)
  useLayoutEffect(() => {
    const entry = urls.get(file) ?? { url: URL.createObjectURL(file), refs: 0 }
    urls.set(file, entry)
    entry.refs++
    ref.current!.src = entry.url
    return () => {
      if (--entry.refs === 0) {
        URL.revokeObjectURL(entry.url)
        urls.delete(file)
      }
    }
  }, [file])
  return <img ref={ref} alt={alt} className={className} />
}

type Viewer = { file: File; title: string; id?: number }

/** 展示待上传图或按编号切换最近原图，切换后恢复适应窗口。 */
function OriginalViewer({
  view,
  rows,
  change,
  close,
}: {
  view: Viewer
  rows: Original[]
  change: (row: Original) => void
  close: () => void
}) {
  const [enlarged, setEnlarged] = useState(false)
  const index = rows.findIndex((row) => row.question_id === view.id)
  return (
    <Dialog title={view.title} onClose={close}>
      <div key={view.id} role="region" aria-label="图片查看区" tabIndex={0} className="original-scroll">
        <Screenshot
          className={'original-full' + (enlarged ? ' enlarged' : '')}
          alt={view.title}
          file={view.file}
        />
      </div>
      <div className="row viewer-actions">
        <button className="outlined" onClick={() => setEnlarged(!enlarged)} aria-pressed={enlarged}>
          <Expand size={16} />
          {enlarged ? '适应窗口' : '放大原图'}
        </button>
        {index >= 0 && (
          <>
            <button
              disabled={!index}
              onClick={() => {
                setEnlarged(false)
                change(rows[index - 1])
              }}
            >
              <ChevronLeft size={16} />
              上一张
            </button>
            <span>
              {index + 1} / {rows.length}
            </span>
            <button
              disabled={index === rows.length - 1}
              onClick={() => {
                setEnlarged(false)
                change(rows[index + 1])
              }}
            >
              下一张
              <ChevronRight size={16} />
            </button>
          </>
        )}
      </div>
    </Dialog>
  )
}

const labels = { single: '错题截图', multi: '多题截图' }

type Draft = { file: File }
type OpenReview = (originId: number, split?: boolean) => void

/** 管理待传图、保存回执和独立的共享列表。 */
export function Upload({ openReview, scroll }: { openReview: OpenReview; scroll: number }) {
  const [type, setType] = useState<UploadType>('single')
  const label = labels[type]
  const [unconfirmed, setUnconfirmed] = useState<Draft>()
  const [draft, setDraft] = useState<Draft>()
  const file = draft?.file
  const [checking, check] = useState(false),
    [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [error, fail] = useState(''),
    [notice, say] = useState('')
  const [dragging, setDragging] = useState(false)
  const [zoom, setZoom] = useState<Viewer>()
  const input = useRef<HTMLInputElement>(null),
    selection = useRef<AbortController | null>(null)
  const writing = useRef<AbortController | null>(null)
  const cards = useRecent()
  const { recent, state, refresh } = cards
  const restore = useRef(scroll)

  useLayoutEffect(() => {
    if (restore.current && state !== 'loading') {
      window.scrollTo(0, restore.current)
      restore.current = 0
    }
  }, [state])

  useEffect(
    () => () => {
      writing.current?.abort()
      selection.current?.abort()
    },
    [],
  )

  useEffect(() => {
    if (zoom?.id && !recent.some((row) => row.file === zoom.file)) setZoom(undefined)
  }, [recent, zoom])

  /** 核对不明保存回执时保留当前待传图片。 */
  async function reload() {
    const selected = selection.current
    if ((await refresh()) && unconfirmed && selected === selection.current) {
      setUnconfirmed(undefined)
      setSaveError('')
      say('已刷新，请核对最近上传，避免重复保存。')
    }
  }

  /** 只接受最近一次通过完整校验的选择。 */
  const choose = useCallback(
    async (files: File[]) => {
      if (!files.length) return
      selection.current?.abort()
      const ctrl = new AbortController()
      selection.current = ctrl
      setDragging(false)
      fail('')
      say('')
      check(true)
      try {
        if (files.length !== 1) throw new Error('每次只能选择一张图片。')
        await validate(files[0], ctrl.signal)
        if (!ctrl.signal.aborted) {
          setDraft({ file: files[0] })
          setSaveError('')
          setUnconfirmed(undefined)
        }
      } catch (e) {
        if (!ctrl.signal.aborted) fail(e instanceof Error ? e.message : '无法读取图片。')
      } finally {
        if (!ctrl.signal.aborted) check(false)
      }
    },
    [],
  )

  useEffect(() => {
    /** 弹窗打开时不替换图片。 */
    function paste(e: ClipboardEvent) {
      if (!e.clipboardData?.files.length) return
      e.preventDefault()
      if (!zoom) void choose(Array.from(e.clipboardData.files))
    }
    window.addEventListener('paste', paste)
    return () => window.removeEventListener('paste', paste)
  }, [choose, zoom])

  /** 取消校验并释放待上传状态。 */
  function remove() {
    selection.current?.abort()
    selection.current = null
    check(false)
    setDraft(undefined)
    setSaveError('')
    setUnconfirmed(undefined)
    if (input.current) input.current.value = ''
    fail('')
    say('')
  }

  /** 保存使用点击时的截图与分类，仅清理同一次选择，保留随后选中的新图。 */
  async function save() {
    if (writing.current || !file || checking || draft === unconfirmed) return
    const ctrl = new AbortController()
    writing.current = ctrl
    setSaving(true)
    setUnconfirmed(undefined)
    setSaveError('')
    fail('')
    say('')
    try {
      await saveOriginal(file, type, ctrl.signal)
      if (ctrl.signal.aborted) return
      setDraft((current) => (current === draft ? undefined : current))
      say(`${label}已保存`)
      void refresh(true)
    } catch (e) {
      if (ctrl.signal.aborted) return
      setUnconfirmed(e instanceof UnconfirmedUpload ? draft : undefined)
      setSaveError(`${label}保存异常。${e instanceof Error ? e.message : '请重试。'}`)
    } finally {
      writing.current = null
      if (!ctrl.signal.aborted) setSaving(false)
    }
  }

  /** 以清单内的原始文件打开查看器。 */
  function viewCard(row: Original) {
    setZoom({ file: row.file, id: row.question_id, title: `${labels[row.type]} #${row.question_id}` })
  }
  const selectFile = () => input.current?.click()
  return (
    <main className="upload">
      <div className="composer">
        <section className="hero">
          <h1>上传错题或多题截图</h1>
          <p>{type === 'single' ? '保存后，可在题卡中识别这道错题。' : '一张图可以包含多道题，整张原图一起保存。'}</p>
        </section>
        <div className="methods" role="group" aria-label="截图类型">
          <button aria-pressed={type === 'multi'} onClick={() => setType('multi')}>
            <FileText size={18} />
            多题截图
          </button>
          <button aria-pressed={type === 'single'} onClick={() => setType('single')}>
            <Image size={18} />
            错题截图
          </button>
        </div>
        <input
          ref={input}
          type="file"
          hidden
          accept="image/jpeg,image/png"
          aria-label={label}
          onChange={(e) => {
            void choose(Array.from(e.target.files ?? []))
            e.target.value = ''
          }}
        />
        <section
          className={'dropzone' + (dragging ? ' over' : '')}
          onDragOver={(e) => {
            e.preventDefault()
            if (!zoom) setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDragging(false)
            if (!zoom) void choose(Array.from(e.dataTransfer.files))
          }}
        >
          {file ? (
            <>
              <div className="row confirm">
                <h2>确认{label}</h2>
                <span>请检查图片中是否有个人信息</span>
              </div>
              <div className="attachment">
                <button
                  className="preview"
                  aria-label="放大待上传截图"
                  onClick={() => setZoom({ file, title: '待上传截图' })}
                >
                  <Screenshot alt="待上传截图" file={file} />
                </button>
                <div className="row pending">
                  <button className="link" onClick={remove}>
                    <X size={16} />
                    移除
                  </button>
                  <button className="outlined" onClick={selectFile}>
                    更换图片
                  </button>
                  <button className="save" disabled={checking || saving || draft === unconfirmed} onClick={save}>
                    <CloudUpload size={16} />
                    {saving ? '保存中…' : '上传并保存'}
                  </button>
                </div>
              </div>
              <div className="row file-note">
                <h3 title={file.name}>{file.name}</h3>
                <span>待上传 · 点击图片可放大</span>
              </div>
            </>
          ) : (
            <button className="drop" onClick={selectFile}>
              <span className="tile">
                <CloudUpload size={38} />
              </span>
              <strong>上传{label}</strong>
              <span>拖拽图片到这里，或按 ⌘ V / Ctrl V 粘贴</span>
              <small>JPG、PNG　·　一次一张　·　最大 16 MiB</small>
              <span className="cta">
                <Plus size={18} />
                选择{label}
              </span>
            </button>
          )}
          {checking && <p role="status">正在检查图片…</p>}
          {error && <p role="alert">{error}</p>}
          {saveError && (
            <p role="alert">
              {saveError}
              {unconfirmed && (
                <button className="link" disabled={state === 'loading'} onClick={reload}>
                  刷新并核对
                </button>
              )}
            </p>
          )}
          {notice && (
            <p role="status" className="saved">
              {notice}
            </p>
          )}
          <p className="hint">
            <Info size={16} />
            {type === 'single'
              ? '上传仅保存原图，点击「题目识别」后开始识别。'
              : '上传仅保存原图，点击「多题识别」可进入分题页。'}
          </p>
        </section>
      </div>
      <RecentCards cards={cards} reload={reload} view={viewCard} openReview={openReview} />
      {zoom && (
        <OriginalViewer view={zoom} rows={recent} change={viewCard} close={() => setZoom(undefined)} />
      )}
    </main>
  )
}

/** 按浏览器时区显示相对日期，完整本地时间保留在提示中。 */
function localTime(date: Date) {
  const today = new Date()
  const yesterday = new Date()
  yesterday.setDate(today.getDate() - 1)
  const label =
    date.toDateString() === today.toDateString()
      ? '今天'
      : date.toDateString() === yesterday.toDateString()
        ? '昨天'
        : `${date.getMonth() + 1}/${date.getDate()}`
  return (
    label + ' ' + date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  )
}

/** 独立的删除、图片和识别按钮各自操作当前编号。 */
function RecentCards({
  cards,
  reload,
  view,
  openReview,
}: {
  openReview: OpenReview
  cards: ReturnType<typeof useRecent>
  reload: () => void
  view: (row: Original) => void
}) {
  const { recent, state, active, problem, syncError, outcomes, marked, sharedRounds, identify, discard } = cards
  const busy = recent.filter((row) => row.status === 1).length
  return (
    <aside className="recent">
      <div className="row heading">
        <Layers size={19} />
        <h2>最近上传</h2>
        <small>共享题卡 · {recent.length} 张</small>
        {busy > 0 && <span role="status">{busy} 张识别中</span>}
        <button
          className="link"
          onClick={reload}
          disabled={state === 'loading'}
          aria-label={state === 'error' ? '重新加载' : '刷新最近上传'}
        >
          <RefreshCw size={15} />
          {state === 'error' ? '重新加载' : '刷新'}
        </button>
      </div>
      <p>题目识别会将本张原图发送至方舟；如需配图，可能再次发送并计费。</p>
      {Object.entries(outcomes).filter(([id]) => !recent.some(row => row.question_id === +id))
        .map(([id, result]) => <p key={id} role="status">#{id} {result.message}{result.uncertain && marked?.has(+id) && <>
          ，请先核对原图编号。<button className="link" disabled={!!active.get(+id)} onClick={event => {
            if (event.detail <= 1) void identify(+id, true)
          }}>{chargedRetry}</button>
        </>}</p>)}
      {state === 'loading' && !recent.length && <p role="status">正在加载最近上传…</p>}
      {problem && <p role="alert">{problem}</p>}
      {syncError && state === 'ready' && <p role="status">识别状态暂不可用，请先刷新核对，勿重复提交。</p>}
      {state === 'empty' && <p className="empty">暂无上传记录</p>}
      <div className="original-grid">
        {recent.map((row, i) => {
          const { question_id: id, status } = row
          const job = active.get(id)
          const result = outcomes[id]
          const sharedRetry = sharedRounds.get(id) === 'retry'
          const retry = !!marked?.has(id) || !!result?.uncertain || sharedRetry
          const date = new Date(row.create_time)
          return (
            <article key={id} aria-label={`${labels[row.type]}题卡 ${id}`} className={status === 1 ? 'busy' : ''}>
              <div className="row caption">
                <button
                  aria-label="删除题卡"
                  title="删除题卡"
                  className="dismiss"
                  onClick={(event) => {
                    if (event.detail <= 1) void discard(id)
                  }}
                  disabled={job?.phase === 'deleting'}
                >
                  <CircleX size={22} strokeWidth={1.65} />
                </button>
                <strong title={String(id)}>#{id}</strong>
                {i === 0 && <span>最新</span>}
                <time dateTime={row.create_time} title={date.toLocaleString()}>
                  {localTime(date)}
                </time>
              </div>
              <button className="sample" aria-label={`放大截图 ${id}`} onClick={() => view(row)}>
                <Screenshot alt={`截图 ${id}`} file={row.file} />
              </button>
              {result && <small role="status">#{id} {result.message}{result.completed && '；' + (
                state === 'error' || (job?.phase === 'settled' && syncError) ? '当前共享状态暂未核实' :
                job?.phase === 'settled' || state === 'loading' ? '正在核对当前共享状态' :
                  ['当前共享状态：待识别', '当前共享状态：识别中', '当前共享状态：已入库'][status]
              )}</small>}
              {sharedRetry && status === 0 && <small role="status">共享识别从「识别中」回到「待识别」，上游可能已计费</small>}
              {status === 2 && !result?.completed && <small>已入库</small>}
              <div className="foot">
                <span>{labels[row.type]}</span>
                {row.type === 'single' ? (
                  <button
                    className={['idle', 'running', 'done'][status]}
                    disabled={status === 1 || !!job}
                    onClick={(event) => {
                      if (event.detail > 1) return
                      if (status === 2) openReview(id)
                      else void identify(id, retry)
                    }}
                  >
                    {status === 0 ? (
                      <>
                        <ScanText size={16} />
                        {retry ? chargedRetry : '题目识别'}
                      </>
                    ) : status === 1 ? (
                      <>
                        <LoaderCircle className="spinner" size={16} />
                        识别中
                      </>
                    ) : (
                      <>
                        <ClipboardCheck size={17} />
                        题目审核
                        <ChevronRight size={14} />
                      </>
                    )}
                  </button>
                ) : (
                  <button className="idle" disabled={!!job} onClick={() => openReview(id, true)}>
                    <ScanText size={16} />
                    多题识别
                  </button>
                )}
              </div>
            </article>
          )
        })}
      </div>
    </aside>
  )
}
