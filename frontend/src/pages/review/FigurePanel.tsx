import { useLayoutEffect, useRef, useState } from 'react'
import { Expand, LoaderCircle, RefreshCw } from 'lucide-react'
import { DrawingError, regenerateFigure, type Figure, type Question } from '../../api/question'
import { Dialog } from '../../components/dialog'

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

type Props = {
  initial: Question
  onDirty: (dirty: boolean) => void
  viewOriginal: () => void
}

/** 配图使用独立状态，任何正文保存回执都不能把新图还原成旧图。 */
export function FigurePanel({ initial, onDirty, viewOriginal }: Props) {
  const [figure, setFigure] = useState<Figure>(initial)
  const [prompt, setPrompt] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [updated, setUpdated] = useState(false)
  const active = useRef<AbortController | null>(null)

  useLayoutEffect(() => () => active.current?.abort(), [])
  useLayoutEffect(() => {
    onDirty(pending || (prompt !== null && prompt !== figure.user_prompt))
  }, [pending, prompt, figure, onDirty])

  /** 同一弹窗只允许一次在途请求，离开后丢弃旧题的响应。 */
  async function generate(text: string) {
    if (active.current) return
    const ctrl = new AbortController()
    active.current = ctrl
    setPending(true)
    setError('')
    try {
      const result = await regenerateFigure(initial, figure.figure_version, text, ctrl.signal)
      if (ctrl.signal.aborted) return
      setFigure(result)
      setUpdated(true)
      setPrompt(null)
    } catch (reason) {
      if (ctrl.signal.aborted) return
      setError(reason instanceof DrawingError ? reason.message :
        '请求超时或未收到有效回执，结果尚未确认。请先核对配图，避免重复计费。')
    } finally {
      active.current = null
      if (!ctrl.signal.aborted) setPending(false)
    }
  }

  const preview = figure.svg
    ? <QuestionFigure key={figure.figure_version} svg={figure.svg} />
    : <p className="review-muted">暂无配图</p>

  return (
    <section className="review-panel">
      <div className="panel-heading">
        <h2>配图</h2>
        <div className="review-actions">
          {updated && <span role="status" className="figure-updated">配图已更新</span>}
          <button className="review-lite" onClick={() => {
            setPrompt(figure.user_prompt)
            setUpdated(false)
            setError('')
          }}><RefreshCw size={15} />重新生图</button>
        </div>
      </div>
      {preview}
      {prompt !== null && (
        <Dialog title="重新生成配图" locked={pending} onClose={() => setPrompt(null)}>
          <div className="drawing-content">
            <div>
              <div className="panel-heading">
                <h3>当前配图</h3>
                <button className="review-link" onClick={viewOriginal}><Expand size={15} />对照原图</button>
              </div>
              {preview}
            </div>
            <div>
              <label htmlFor="drawing-prompt">用户提示词</label>
              <p className="review-muted">
                {figure.prompt_source === 'recorded' ? '上次成功生成当前配图时使用的提示词' :
                  figure.prompt_source === 'default' ? '根据题干生成的默认提示词' : '暂无提示词，请填写绘图要求'}
              </p>
              <textarea id="drawing-prompt" rows={10} autoComplete="off" spellCheck={false}
                value={prompt} readOnly={pending} onChange={event => setPrompt(event.target.value)} />
            </div>
          </div>
          <p className="drawing-warning">
            确认后将把本题原始截图和用户提示词发送给模型，可能产生费用。成功后立即替换当前配图，无需另行保存。
          </p>
          {error && <p className="review-error" role="alert">{error}</p>}
          <div className="review-actions drawing-actions">
            <button className="review-outline" disabled={pending} onClick={() => setPrompt(null)}>取消</button>
            <button className="review-primary" disabled={pending || !prompt.trim()} onClick={() => generate(prompt)}>
              {pending ? <><LoaderCircle size={16} className="drawing-spinner" />生成中</> : '确认生成'}
            </button>
          </div>
        </Dialog>
      )}
    </section>
  )
}
