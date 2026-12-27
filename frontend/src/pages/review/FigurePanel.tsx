import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { Expand, LoaderCircle, RefreshCw } from 'lucide-react'
import { drawingBody, DrawingError, regenerateFigure, type Figure, type Question } from '../../api/question'
import { Dialog } from '../../components/dialog'

type Frame = { id: number; svg: string }
type ImageProps = { svg: string; hidden: boolean; onResult: (url: string | null) => void }

/** 每个图片节点独占 Blob URL，显示时直接复用已经加载好的节点。 */
function QuestionFigure({ svg, hidden, onResult }: ImageProps) {
  const ref = useRef<HTMLImageElement>(null)
  const report = useEffectEvent(onResult)
  useLayoutEffect(() => {
    const image = ref.current!
    // 独立 XML 图片需要 SVG 命名空间；仅为缺省的历史裸图补上声明。
    const source = svg.replace(/^<svg(?=\s|>)(?![^>]*\sxmlns\s*=)/, '<svg xmlns="http://www.w3.org/2000/svg"')
    let url: string | undefined
    /** 同一节点仅接收首次加载结果，显示期间不再监听旧事件。 */
    function settle(result: string | null) {
      image.onload = image.onerror = null
      report(result)
    }
    try {
      url = URL.createObjectURL(new Blob([source], { type: 'image/svg+xml' }))
      image.onload = () => settle(image.src)
      image.onerror = () => settle(null)
      image.src = url
    } catch {
      settle(null)
    }
    return () => {
      image.onload = image.onerror = null
      image.removeAttribute('src')
      if (url) URL.revokeObjectURL(url)
    }
  }, [svg])
  return <img ref={ref} className="review-figure" alt="题目配图" hidden={hidden} />
}

type Props = {
  initial: Question
  onDirty: (dirty: boolean) => void
  viewOriginal: () => void
}

/** 服务端已保存的版本与屏幕上已加载的图片分开维护，正文保存不会回退二者。 */
export function FigurePanel({ initial, onDirty, viewOriginal }: Props) {
  const [figure, setFigure] = useState<Figure>(initial)
  const [shown, setShown] = useState<{ frame: Frame; url: string }>()
  const [loading, setLoading] = useState<Frame | undefined>(() =>
    initial.svg ? { id: 0, svg: initial.svg } : undefined)
  const [progress, setProgress] = useState('')
  const [displayError, setDisplayError] = useState('')
  const [updated, setUpdated] = useState(false)
  const [prompt, setPrompt] = useState<string | null>(null)
  const [failedPrompt, setFailedPrompt] = useState<string | null>(null)
  const [error, setError] = useState('')
  const active = useRef<AbortController | null>(null)
  const sequence = useRef(0)
  const pending = !!progress
  const invalid = prompt === null ? '' : promptError(initial.origin_id, prompt)

  useLayoutEffect(() => () => active.current?.abort(), [])
  useLayoutEffect(() => {
    const draft = prompt ?? failedPrompt
    onDirty(pending || (draft !== null && draft !== figure.user_prompt))
  }, [pending, prompt, failedPrompt, figure, onDirty])

  /** 请求由题目卡持有，关闭弹窗不影响在途操作。 */
  async function generate(text: string) {
    if (active.current || pending || invalid) return
    const ctrl = new AbortController()
    active.current = ctrl
    const id = ++sequence.current
    setPrompt(null)
    setProgress('配图重新生成中')
    setError('')
    setUpdated(false)
    try {
      const result = await regenerateFigure(initial, figure.figure_version, text, ctrl.signal)
      if (ctrl.signal.aborted || active.current !== ctrl) return
      setFigure(result)
      setFailedPrompt(null)
      setLoading({ id, svg: result.svg })
    } catch (reason) {
      if (ctrl.signal.aborted || active.current !== ctrl) return
      setProgress('')
      setFailedPrompt(text)
      setError(reason instanceof DrawingError ? reason.message :
        '请求超时或未收到有效回执，结果尚未确认。请先核对配图，避免重复计费。')
    } finally {
      if (active.current === ctrl) active.current = null
    }
  }

  /** 只接纳当前加载代次，旧节点的事件不能改变新图的状态。 */
  function finish(frame: Frame, url: string | null) {
    if (frame !== loading || frame.id !== sequence.current) return
    setLoading(undefined)
    setProgress('')
    const generated = figure !== initial
    if (!url) {
      setDisplayError(!generated ? '配图暂不可用' : '新配图已保存，但显示失败')
      return
    }
    setShown({ frame, url })
    setDisplayError('')
    setUpdated(generated)
  }

  /** 用已收到的安全 SVG 重建图片，不提交绘图请求。 */
  function reload() {
    if (!figure.svg || pending) return
    setProgress('正在加载配图')
    setLoading({ id: ++sequence.current, svg: figure.svg })
  }

  const frames = shown ? [shown.frame] : []
  if (loading) frames.push(loading)
  return (
    <section className="review-panel">
      <div className="panel-heading">
        <h2>配图</h2>
        <div className="review-actions">
          {updated && <span role="status" className="figure-updated">配图已更新</span>}
          <button className="review-lite" disabled={pending || !!loading}
            onClick={() => setPrompt(failedPrompt ?? figure.user_prompt)}>
            <RefreshCw size={15} />重新生图
          </button>
        </div>
      </div>
      <div className="figure-stage" aria-busy={pending}>
        {frames.map(frame => <QuestionFigure key={frame.id} svg={frame.svg} hidden={frame === loading}
          onResult={url => finish(frame, url)} />)}
        {pending && <div className="figure-progress" role="status">
          <LoaderCircle size={22} className="drawing-spinner" aria-hidden="true" />{progress}
        </div>}
        {!pending && !figure.svg && <p className="review-muted">暂无配图</p>}
      </div>
      {!pending && displayError && <div className="review-actions figure-message" role="alert">
        <span className="review-error">{displayError}{shown && '，上方为旧图'}</span>
        <button className="review-link" onClick={reload}>重新加载</button>
      </div>}
      {error && <p className="review-error figure-message" role="alert">{error}</p>}
      {prompt !== null && (
        <Dialog title="重新生成配图" onClose={() => setPrompt(null)}>
          <div className="drawing-content">
            <div>
              <div className="panel-heading">
                <h3>{displayError && shown ? '上次可见配图' : '当前配图'}</h3>
                <button className="review-link" onClick={viewOriginal}><Expand size={15} />对照原图</button>
              </div>
              {shown ? <img className="review-figure" alt="题目配图" src={shown.url} /> :
                <p className="review-muted">{displayError || '暂无配图'}</p>}
            </div>
            <div>
              <label htmlFor="drawing-prompt">用户提示词</label>
              <p className="review-muted">
                {failedPrompt !== null ? '已保留上次提交的提示词，可修改后再次生成' :
                  figure.prompt_source === 'recorded' ? '上次成功生成当前配图时使用的提示词' :
                  figure.prompt_source === 'default' ? '根据题干生成的默认提示词' : '暂无提示词，请填写绘图要求'}
              </p>
              <textarea id="drawing-prompt" rows={10} autoComplete="off" spellCheck={false}
                value={prompt} onChange={event => setPrompt(event.target.value)}
                aria-invalid={!!invalid} aria-describedby={invalid ? 'drawing-invalid' : undefined} />
              {invalid && <p id="drawing-invalid" className="review-error" role="alert">{invalid}</p>}
            </div>
          </div>
          <p className="drawing-warning">
            确认后将把本题原始截图和用户提示词发送给模型，可能产生费用。成功后立即替换当前配图，无需另行保存。
          </p>
          <div className="review-actions drawing-actions">
            <button className="review-outline" onClick={() => setPrompt(null)}>取消</button>
            <button className="review-primary" disabled={!!invalid} onClick={() => generate(prompt)}>确认生成</button>
          </div>
        </Dialog>
      )}
    </section>
  )
}

/** 与接口的非空、有效 Unicode 和请求体大小限制保持一致，不修改输入原文。 */
function promptError(origin: number, text: string) {
  if (!/[^\s\u001c-\u001f\u0085]/u.test(text)) return '请填写用户提示词'
  if (/[\uD800-\uDFFF]/u.test(text)) return '提示词包含无效字符，请修改后再试'
  if (new TextEncoder().encode(drawingBody(origin, text)).byteLength > 2 * 1024 * 1024) return '提示词过长，请精简后再试'
  return ''
}
