import { useEffect, useRef, useState } from 'react'
import { ArrowRight, ChevronRight, CloudUpload, FileText, RotateCw, Trash2 } from 'lucide-react'
import { message, request, type Paper, type Recent } from '../../../api/papers'
import { Dialog } from '../../../components/dialog'

interface Props {
  onExpired: () => void
  open: (paper: Paper, resume: boolean) => void
}

export function Upload({ open, onExpired }: Props) {
  const [recent, setRecent] = useState<Recent[]>()
  const [file, setFile] = useState<File>()
  const [enlarged, setEnlarged] = useState(false)
  const [url, setUrl] = useState('')
  const [mode, setMode] = useState('page')
  const [rotation, setRotation] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const sent = useRef(false), requestId = useRef('')
  function resetRequest() { requestId.current = crypto.randomUUID() }

  useEffect(() => {
    if (!file) return
    const preview = URL.createObjectURL(file)
    setUrl(preview)
    return () => URL.revokeObjectURL(preview)
  }, [file])

  useEffect(() => {
    request<Recent[]>('')
      .then(setRecent)
      .catch((e) => setError(message(e, onExpired)))
  }, [onExpired])

  function choose(next?: File) {
    if (sent.current) return
    resetRequest()
    setDragging(false)
    setRotation(0)
    setError('')
    setFile(undefined)
    if (!next) return
    if (!['image/jpeg', 'image/png'].includes(next.type)) return setError('请选择 JPG 或 PNG 图片')
    if (next.size > 16 * 1024 * 1024) return setError('图片不能超过 16 MB')
    setFile(next)
  }

  async function start(id?: string) {
    if (sent.current) return
    sent.current = true
    try {
      setBusy(true)
      setError('')
      const resume = !!id
      if (!id && file) {
        const body = new FormData()
        body.append('file', file)
        body.append('consent', 'send-to-ark')
        body.append('requestId', requestId.current)
        id = (
          await request<{ id: string }>('?rotation=' + rotation + '&mode=' + mode, { method: 'POST', body })
        ).id
      }
      open(await request<Paper>('/' + id), resume)
    } catch (e) {
      setError(message(e, onExpired))
      sent.current = false
      setBusy(false)
    }
  }

  return (
    <>
      <section className="paper sheet upload">
        <div className="bar">
          <h2>上传错题</h2>
          <label>
            图片类型　
            <select aria-label="图片类型" value={mode} disabled={busy} onChange={(e) => { resetRequest(); setMode(e.target.value) }}>
              <option value="page">一页试卷</option>
              <option value="single">一道题</option>
            </select>
          </label>
        </div>
        <input
          ref={input}
          hidden
          type="file"
          accept="image/jpeg,image/png"
          aria-label="试卷图片"
          onChange={(e) => {
            choose(e.target.files?.[0])
            e.target.value = ''
          }}
        />
        <button
          className={'dropzone' + (dragging ? ' over' : '')}
          onClick={() => input.current?.click()}
          disabled={busy}
          onDragOver={(e) => {
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault()
            choose(e.dataTransfer.files[0])
          }}
        >
          <CloudUpload />
          <strong>上传一道题或一页试卷</strong>
          <span>选择 JPG 或 PNG 图片，识别后按题自动保存。</span>
          <u>选择图片，或拖到这里</u>
        </button>
        {file && (
          <div className="bar attachment">
            <button aria-label="放大预览" onClick={() => setEnlarged(true)}>
              <img alt="试卷预览" src={url} style={{ transform: 'rotate(' + rotation + 'deg)' }} />
            </button>
            {enlarged && (
              <Dialog title="试卷预览" onClose={() => setEnlarged(false)}>
                <img
                  alt="整张试卷"
                  className="full-page"
                  src={url}
                  style={{ transform: 'rotate(' + rotation + 'deg)' }}
                />
              </Dialog>
            )}
            <div className="filename">
              <h3>{file.name}</h3>
              <p>第 1 页 · {Math.ceil(file.size / 1024)} KB</p>
            </div>
            <button className="outlined" disabled={busy} onClick={() => { resetRequest(); setRotation((rotation + 90) % 360) }}>
              <RotateCw />
              旋转
            </button>
            <button className="outlined" disabled={busy} onClick={() => choose()}>
              <Trash2 />
              删除
            </button>
          </div>
        )}
        <p className="notice">所选图片将发送至火山方舟进行识别，请先遮挡姓名、学校等个人信息。预览、删除或重新选择不会发送；点击开始识别仅授权本次所选图。</p>
        {error && <p role="alert">{error}</p>}
        <div className="bar">
          <p>识别后自动保存，可稍后校对</p>
          <button disabled={!file || busy || !recent} className="primary" onClick={() => start()}>
            {busy ? '正在打开' : '开始识别'}
            <ArrowRight />
          </button>
        </div>
      </section>
      <section className="paper sheet recent">
        <h2>最近上传</h2>
        {!recent && !error && <p>正在加载…</p>}
        {!recent && error && (
          <button className="outlined" onClick={() => location.reload()}>
            重新加载
          </button>
        )}
        {recent?.length === 0 && <p>还没有上传试卷</p>}
        {recent?.map((item) => (
          <button disabled={busy} className="bar" key={item.id} onClick={() => start(item.id)}>
            <FileText />
            <span>
              <strong>{item.name}</strong>
              <small>
                {item.total} 题 · {item.pending} 题待校对
              </small>
            </span>
            {item.stage === 'failed'
              ? '识别失败'
              : item.stage !== 'ready'
                ? '查看进度'
                : item.pending
                  ? '继续校对'
                  : '查看结果'}
            <ChevronRight />
          </button>
        ))}
      </section>
    </>
  )
}
