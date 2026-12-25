import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ClipboardPaste,
  CloudUpload,
  Expand,
  Eye,
  Image,
  Info,
  Monitor,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react'
import { queryOriginals, saveOriginal, UnconfirmedUpload, type Original } from '../../api/upload'
import { Dialog } from '../../components/dialog'
import { validate } from './validate'
import './upload.css'

// A card and the open dialog can outlive each other. Release the URL only
// when the last mounted <img> stops displaying this particular File.
const urls = new WeakMap<File, { url: string; refs: number }>()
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

function OriginalViewer({ file, title, close }: { file: File; title: string; close: () => void }) {
  const [enlarged, setEnlarged] = useState(false)
  return (
    <Dialog title={title} onClose={close}>
      <div role="region" aria-label="图片查看区" tabIndex={0} className="original-scroll">
        <Screenshot className={'original-full' + (enlarged ? ' enlarged' : '')} alt={title} file={file} />
      </div>
      <button className="outlined" onClick={() => setEnlarged(!enlarged)} aria-pressed={enlarged}>
        <Expand size={16} />
        {enlarged ? '适应窗口' : '放大原图'}
      </button>
    </Dialog>
  )
}

const methods = [
  { name: '图片上传', icon: Image },
  { name: '粘贴截图', icon: ClipboardPaste },
  { name: '截屏上传', icon: Monitor },
] as const

type RecentState = 'loading' | 'empty' | 'ready' | 'error'
export function Upload() {
  const [method, setMethod] = useState(0)
  const [unconfirmed, setUnconfirmed] = useState(false)
  const [file, setFile] = useState<File>()
  const [checking, check] = useState(false),
    [saving, setSaving] = useState(false)
  const [error, fail] = useState(''),
    [notice, say] = useState('')
  const [recent, setRecent] = useState<Original[]>([]),
    [state, setState] = useState<RecentState>('loading')
  const [queryError, setQueryError] = useState(''),
    [dragging, setDragging] = useState(false)
  const [zoom, setZoom] = useState<{ file: File; title: string; recent?: boolean }>()
  const input = useRef<HTMLInputElement>(null),
    selection = useRef<AbortController | null>(null)
  const writing = useRef<AbortController | null>(null),
    reading = useRef<AbortController | null>(null)

  const refresh = useCallback(async (saved = false, verify = false) => {
    reading.current?.abort()
    const selected = selection.current
    const ctrl = new AbortController()
    reading.current = ctrl
    setState('loading')
    try {
      const next = await queryOriginals(ctrl.signal)
      if (ctrl.signal.aborted) return
      // 刷新只关闭旧清单的预览，保留尚未上传的图片。
      setZoom((current) => (current?.recent ? undefined : current))
      if (verify && selected === selection.current) {
        setUnconfirmed(false)
        fail('')
        say('已刷新，请核对最近上传，避免重复保存。')
      }
      setRecent(next)
      setState(next.length ? 'ready' : 'empty')
    } catch {
      if (ctrl.signal.aborted) return
      setQueryError(saved ? '已保存，最近上传加载失败' : '最近上传加载失败')
      setRecent([])
      setState('error')
    }
  }, [])

  useEffect(() => {
    void refresh()
    return () => {
      reading.current?.abort()
      writing.current?.abort()
      selection.current?.abort()
    }
  }, [refresh])

  const choose = useCallback(async (files: File[]) => {
    if (writing.current || !files.length) return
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
        setFile(files[0])
        setUnconfirmed(false)
      }
    } catch (e) {
      if (!ctrl.signal.aborted) fail(e instanceof Error ? e.message : '无法读取图片。')
    } finally {
      if (!ctrl.signal.aborted) check(false)
    }
  }, [])

  useEffect(() => {
    function paste(e: ClipboardEvent) {
      if (!e.clipboardData?.files.length) return
      e.preventDefault()
      if (!zoom) void choose(Array.from(e.clipboardData.files))
    }
    window.addEventListener('paste', paste)
    return () => window.removeEventListener('paste', paste)
  }, [choose, zoom])

  function remove() {
    selection.current?.abort()
    selection.current = null
    check(false)
    setFile(undefined)
    setUnconfirmed(false)
    if (input.current) input.current.value = ''
    fail('')
    say('')
  }

  async function save() {
    if (writing.current || !file || checking || unconfirmed) return
    const ctrl = new AbortController()
    writing.current = ctrl
    setSaving(true)
    fail('')
    say('')
    try {
      await saveOriginal(file, ctrl.signal)
      if (ctrl.signal.aborted) return
      remove()
      say('上传成功')
      void refresh(true)
    } catch (e) {
      if (ctrl.signal.aborted) return
      setUnconfirmed(e instanceof UnconfirmedUpload)
      fail(e instanceof Error ? e.message : '保存失败，请重试。')
    } finally {
      writing.current = null
      if (!ctrl.signal.aborted) setSaving(false)
    }
  }

  const selectFile = () => input.current?.click()
  return (
    <main className="upload">
      <p className="sharing">
        <Eye size={17} />
        所有能打开本页的人都可以查看最近 3 张原图。上传前，请先遮挡姓名、学校等个人信息。
      </p>
      <div className="narrow">
        <section className="hero">
          <h1>上传错题截图</h1>
          <p>上传一张错题截图，随时回看最近三张原图。</p>
        </section>
        <div className="methods" role="group" aria-label="上传方式">
          {methods.map(({ name, icon: Icon }, i) => (
            <button key={name} aria-pressed={method === i} onClick={() => setMethod(i)}>
              <Icon size={17} />
              {name}
            </button>
          ))}
        </div>
        <input
          ref={input}
          type="file"
          hidden
          accept="image/jpeg,image/png"
          aria-label="错题截图"
          disabled={saving}
          onChange={(e) => {
            void choose(Array.from(e.target.files ?? []))
            e.target.value = ''
          }}
        />
        <section
          className={'dropzone' + (dragging ? ' over' : '')}
          onDragOver={(e) => {
            e.preventDefault()
            if (!saving && !zoom) setDragging(true)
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
                <h2>确认截图</h2>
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
                  <button className="link" disabled={saving} onClick={remove}>
                    <X size={16} />
                    移除
                  </button>
                  <button className="outlined" disabled={saving} onClick={selectFile}>
                    更换图片
                  </button>
                  <button className="save" disabled={checking || saving || unconfirmed} onClick={save}>
                    <CloudUpload size={16} />
                    {saving ? '保存中…' : '上传并保存'}
                  </button>
                </div>
              </div>
              <div className="row file-note">
                <h3 title={file.name}>{file.name}</h3>
                <span>{method === 0 ? '待上传 · 点击图片可放大' : '按 ⌘V 或 Ctrl+V 粘贴替换'}</span>
              </div>
            </>
          ) : (
            <DropArea method={method} selectFile={selectFile} />
          )}
        </section>
        <p className="hint">
          <Info size={16} />
          只保存原图，不自动识别或加入个人错题本。
        </p>
        {checking && <p role="status">正在检查图片…</p>}
        {error && <p role="alert">{error}</p>}
        {unconfirmed && (
          <button className="link" disabled={state === 'loading'} onClick={() => void refresh(false, true)}>
            刷新并核对
          </button>
        )}
        {notice && (
          <p role="status" className="saved">
            {notice}
          </p>
        )}
        <section>
          <div className="row heading">
            <h2>
              最近上传<small>共享截图 · 仅展示最新 3 张</small>
            </h2>
            <button
              className="link"
              onClick={() => void refresh(false, unconfirmed)}
              disabled={state === 'loading'}
              aria-label={state === 'error' ? '重新加载' : '刷新最近上传'}
            >
              <RefreshCw size={15} />
              {state === 'error' ? '重新加载' : '刷新'}
            </button>
          </div>
          {state === 'loading' && <p role="status">正在加载最近上传…</p>}
          {state === 'error' && <p role="alert">{queryError}</p>}
          {state === 'empty' && <p className="empty">暂无上传记录</p>}
          <div className="original-grid">
            {recent.map((row) => (
              <article key={row.question_id}>
                <button
                  aria-label={`放大截图 ${row.question_id}`}
                  onClick={() =>
                    setZoom({ file: row.file, title: `共享截图 #${row.question_id}`, recent: true })
                  }
                >
                  <Screenshot alt={`截图 ${row.question_id}`} file={row.file} />
                  <span className="row caption">
                    <strong>编号 {row.question_id}</strong>
                    <time dateTime={row.create_time}>{new Date(row.create_time).toLocaleString()}</time>
                    <Expand size={15} />
                  </span>
                </button>
              </article>
            ))}
          </div>
        </section>
      </div>
      {zoom && <OriginalViewer file={zoom.file} title={zoom.title} close={() => setZoom(undefined)} />}
    </main>
  )
}

function DropArea({ method, selectFile }: { method: number; selectFile: () => void }) {
  if (method === 0)
    return (
      <button className="drop" onClick={selectFile}>
        <span className="tile">
          <CloudUpload size={34} />
        </span>
        <strong>上传数学错题截图</strong>
        <span>拖拽图片到这里，或按 ⌘V / Ctrl+V 粘贴</span>
        <small>JPG、PNG　·　一次一张　·　最大 16 MiB</small>
        <span className="cta">
          <Plus size={17} />
          选择图片
        </span>
      </button>
    )
  const screen = method === 2
  const Icon = methods[method].icon
  return (
    <div className="drop" tabIndex={0}>
      <span className="tile">
        <Icon size={34} />
      </span>
      <strong>{screen ? '框选题目，截屏后粘贴到这里' : '复制一张图片，然后在这里粘贴'}</strong>
      <div className="shortcut">
        <span>
          Mac <kbd>{screen ? 'Control+Shift+Command+4' : '⌘V'}</kbd>
        </span>
        <span>
          Windows <kbd>{screen ? 'Win+Shift+S' : 'Ctrl+V'}</kbd>
        </span>
      </div>
      <span>{screen ? '截取后回到这里，按 ⌘V 或 Ctrl+V 粘贴。' : '粘贴后可以预览和更换图片。'}</span>
      <button className="link" onClick={selectFile}>
        <Image size={16} />
        从文件选择图片
      </button>
    </div>
  )
}
