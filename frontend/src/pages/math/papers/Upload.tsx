import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CloudUpload, Trash2 } from 'lucide-react'
import { buf as crc32 } from 'crc-32'
import { queryOriginals, saveOriginal, type Original } from '../../../api/math'
import { Dialog } from '../../../components/dialog'
import type { JpegResult } from './jpeg.worker'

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
      if (--entry.refs === 0) { URL.revokeObjectURL(entry.url); urls.delete(file) }
    }
  }, [file])
  return <img ref={ref} alt={alt} className={className} />
}

function OriginalViewer({file, title, close}: {file:File; title:string; close:()=>void}) {
  const [enlarged, setEnlarged] = useState(false)
  return <Dialog title={title} onClose={close}>
    <button className="outlined" onClick={() => setEnlarged(!enlarged)} aria-pressed={enlarged}>
      {enlarged ? '适应宽度' : '放大原图'}
    </button>
    <div role="region" aria-label="图片查看区" tabIndex={0} className="original-scroll">
      <Screenshot className={'original-full' + (enlarged ? ' enlarged' : '')} alt={title} file={file}/>
    </div>
  </Dialog>
}

async function validate(file: File, signal: AbortSignal) {
  if (!file.size) throw new Error('图片为空，请重新选择。')
  if (file.size > 16 * 1024 * 1024) throw new Error('图片不能超过 16 MiB。')
  const bytes = new Uint8Array(await file.arrayBuffer())
  signal.throwIfAborted()
  const damaged = () => new Error('图片损坏，无法预览。')
  const resource = () => new Error('校验图片的可用内存不足，请关闭其他页面或选择较小的图片。')
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v)
  if (!png && !(bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)) {
    throw new Error('请选择 JPG 或 PNG 图片。')
  }
  // Browser decoders may display the first frame of an animation or silently
  // repair a truncated image. Reject those before replacing a good selection.
  if (png) {
    const view = new DataView(bytes.buffer)
    if (bytes.length < 33) throw damaged()
    if (view.getUint32(16) * view.getUint32(20) > 24_000_000) throw new Error('图片不能超过 2400 万像素。')
    let ended = false, animation = false, hasFrameControl = false
    for (let pos = 8; pos + 12 <= bytes.length;) {
      const size = view.getUint32(pos), end = pos + size + 12
      if (end > bytes.length) throw damaged()
      const tag = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8))
      if ((crc32(bytes.subarray(pos + 4, end - 4)) >>> 0) !== view.getUint32(end - 4)) throw damaged()
      if (tag === 'acTL') {
        if (size !== 8 || !view.getUint32(pos + 8)) throw damaged()
        if (view.getUint32(pos + 8) > 1) throw new Error('仅支持单帧图片。')
        animation = true
      }
      if (tag === 'fcTL') hasFrameControl = true
      // IDAT before fcTL is a separate default picture, not the single animation frame.
      if (tag === 'IDAT' && animation && !hasFrameControl) throw new Error('仅支持单帧图片。')
      if (tag === 'IEND') { ended = size === 0 && view.getUint32(pos + 8) === 0xae426082; break }
      pos = end
    }
    if (!ended) throw damaged()
  } else {
    let end = bytes.lastIndexOf(0xd9)
    while (end > 0 && bytes[end - 1] !== 0xff) end = bytes.lastIndexOf(0xd9, end - 1)
    if (end <= 0) throw damaged()
  }
  const bitmap = await createImageBitmap(file).catch((error: Error) => {
    if (error.name === 'QuotaExceededError' || /out of memory|allocation failed/i.test(error.message)) throw resource()
    throw damaged()
  })
  const pixels = bitmap.width * bitmap.height
  bitmap.close()
  signal.throwIfAborted()
  if (pixels > 24_000_000) throw new Error('图片不能超过 2400 万像素。')
  if (!png) {
    const worker = new Worker(new URL('./jpeg.worker.ts', import.meta.url), {type:'module'})
    let stop: (() => void) | undefined
    try {
      const result = await new Promise<JpegResult>((resolve, reject) => {
        stop = () => reject(signal.reason)
        signal.addEventListener('abort', stop, {once:true})
        worker.onmessage = e => resolve(e.data)
        worker.onerror = worker.onmessageerror = () => reject(new Error('无法完成图片校验，请更换图片或稍后再试。'))
        worker.postMessage({bytes:bytes.buffer, pixels}, [bytes.buffer])
      })
      if (result === 'resource') throw resource()
      if (result === 'pixels') throw new Error('图片不能超过 2400 万像素。')
      if (result !== 'valid') throw damaged()
    } finally {
      if (stop) signal.removeEventListener('abort', stop)
      worker.terminate()
    }
  }
}

type RecentState = 'loading' | 'empty' | 'ready' | 'error'
export function Upload() {
  const [file, setFile] = useState<File>()
  const [checking, check] = useState(false), [saving, setSaving] = useState(false)
  const [error, fail] = useState(''), [notice, say] = useState('')
  const [recent, setRecent] = useState<Original[]>([]), [state, setState] = useState<RecentState>('loading')
  const [queryError, setQueryError] = useState(''), [dragging, setDragging] = useState(false)
  const [zoom, setZoom] = useState<{ file: File; title: string; recent?: boolean }>()
  const input = useRef<HTMLInputElement>(null), selection = useRef<AbortController | null>(null)
  const writing = useRef<AbortController | null>(null), reading = useRef<AbortController | null>(null)

  const refresh = useCallback(async (saved = false) => {
    reading.current?.abort()
    const ctrl = new AbortController()
    reading.current = ctrl
    setState('loading')
    try {
      const next = await queryOriginals(ctrl.signal)
      if (ctrl.signal.aborted) return
      // 刷新只关闭旧清单的预览，保留尚未上传的图片。
      setZoom(current => current?.recent ? undefined : current)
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
    return () => { reading.current?.abort(); writing.current?.abort(); selection.current?.abort() }
  }, [refresh])

  const choose = useCallback(async (files: File[]) => {
    if (writing.current || !files.length) return
    selection.current?.abort()
    const ctrl = new AbortController()
    selection.current = ctrl
    setDragging(false); fail(''); say(''); check(true)
    try {
      if (files.length !== 1) throw new Error('每次只能选择一张图片。')
      await validate(files[0], ctrl.signal)
      if (!ctrl.signal.aborted) setFile(files[0])
    } catch (e) {
      if (!ctrl.signal.aborted) fail(e instanceof Error ? e.message : '无法读取图片。')
    } finally { if (!ctrl.signal.aborted) check(false) }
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
    selection.current?.abort(); check(false); setFile(undefined)
    if (input.current) input.current.value = ''
    fail(''); say('')
  }

  async function save() {
    if (writing.current || !file || checking) return
    const ctrl = new AbortController()
    writing.current = ctrl
    setSaving(true); fail(''); say('')
    try {
      await saveOriginal(file, ctrl.signal)
      if (ctrl.signal.aborted) return
      remove(); say('上传成功')
      void refresh(true)
    } catch (e) {
      if (!ctrl.signal.aborted) fail(e instanceof Error ? e.message : '保存失败，请重试。')
    } finally {
      writing.current = null
      if (!ctrl.signal.aborted) setSaving(false)
    }
  }

  return <>
    <section className="paper sheet upload" onDragOver={e => { e.preventDefault(); if (!saving) setDragging(true) }}
      onDragLeave={() => setDragging(false)} onDrop={e => { e.preventDefault(); void choose(Array.from(e.dataTransfer.files)) }}>
      <h1>上传错题截图</h1>
      <div>
        <p><strong>所有能打开此页面的人都可以查看最近上传的三张原图。</strong>请先遮挡姓名、学校等个人信息。</p>
        <p>截图按原样保存，不会进行识别。</p>
      </div>
      <input ref={input} type="file" hidden accept="image/jpeg,image/png" aria-label="错题截图" disabled={saving}
        onChange={e => { void choose(Array.from(e.target.files ?? [])); e.target.value = '' }} />
      <button className={'dropzone' + (dragging ? ' over' : '')} disabled={saving} onClick={() => input.current?.click()}>
        <CloudUpload aria-hidden="true" /><strong>{file ? '更换图片' : '选择图片'}</strong>
        <span>也可以拖入或粘贴截图</span><small>每次一张 JPG / PNG · 最大 16 MiB</small>
      </button>
      {file && <div className="bar attachment">
        <button aria-label="放大待上传截图" onClick={() => setZoom({file, title: '待上传截图'})}><Screenshot alt="待上传截图" file={file}/></button>
        <div className="filename"><h3>{file.name}</h3><p>{Math.ceil(file.size / 1024)} KB · 尚未保存</p></div>
        <button className="outlined" disabled={saving} onClick={remove}><Trash2/>移除</button>
      </div>}
      {error && <p role="alert">{error}</p>}{notice && <p role="status" className="saved">{notice}</p>}
      <div className="bar"><small>{checking ? '正在检查图片…' : '仅在点击保存后上传'}</small>
        <button className="primary" disabled={!file || checking || saving} onClick={save}>{saving ? '保存中…' : '上传并保存'}</button></div>
    </section>
    <section className="paper sheet recent"><div className="bar"><h2>最近上传</h2>
      <button className="outlined" onClick={() => void refresh()} disabled={state === 'loading'}>{state === 'error' ? '重新加载' : '刷新最近上传'}</button></div>
      {state === 'loading' && <p role="status">正在加载最近上传…</p>}
      {state === 'error' && <p role="alert">{queryError}</p>}
      {state === 'empty' && <p>暂无上传记录</p>}
      {recent.length > 0 && <div className="original-grid">{recent.map(row => <article key={row.question_id}>
        <button aria-label={`放大截图 ${row.question_id}`} onClick={() => setZoom({file: row.file, title: `截图 ${row.question_id}`, recent: true})}>
          <Screenshot alt={`截图 ${row.question_id}`} file={row.file}/></button>
        <strong>编号 {row.question_id}</strong><time dateTime={row.create_time}>{new Date(row.create_time).toLocaleString()}</time>
      </article>)}</div>}
    </section>
    {zoom && <OriginalViewer file={zoom.file} title={zoom.title} close={() => setZoom(undefined)}/>}
  </>
}
