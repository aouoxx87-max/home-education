import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Clapperboard, Pause, Play, RotateCcw, Sparkles } from 'lucide-react'
import { DetailError, generateSteps, type Detail, type Step } from '../../api/notebook'
import { Markdown } from '../review/Markdown'
import { Scene } from './Scene'

type Props = {
  item: Detail
  onPlay: () => void
  refresh: () => void
  blocked: boolean
  loading: boolean
}

/** 组件仅在当前题目版本存活，离页或版本变化时释放讲解和未完成请求。 */
export function Lesson({ item, onPlay, refresh, blocked, loading }: Props) {
  const [steps, setSteps] = useState<Step[]>()
  const [error, fail] = useState('')
  const [pending, setPending] = useState(false)
  const active = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => active.current?.abort(), [])

  /** 仅点击生成按钮时发送一次请求，失败需要用户手动重试。 */
  async function generate() {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setPending(true)
    fail('')
    try {
      const result = await generateSteps(item, controller.signal)
      if (!controller.signal.aborted) setSteps(result)
    } catch (reason) {
      if (controller.signal.aborted) return
      fail(reason instanceof DetailError ? reason.message : '未收到有效讲解，模型可能仍在处理，请稍后手动重试')
      if (reason instanceof DetailError && [404, 409].includes(reason.status)) refresh()
    } finally {
      active.current = null
      if (!controller.signal.aborted) setPending(false)
    }
  }

  if (steps) return <Player steps={steps} item={item} onPlay={onPlay} blocked={blocked} loading={loading} />
  const available = !!item.analysis.trim()
  return <section className="box movie wide" aria-busy={pending}>
    <div className="between">
      <Heading />
      <div className="generate">
        <small>{available ? '将调用模型，可能产生费用' : '请先在题目审核页补充解析'}</small>
        <button className="primary" disabled={!available || pending || blocked || loading} onClick={generate}>
          <Sparkles size={18} />{pending ? '正在生成…' : error ? '重新生成讲解' : '生成动画讲解'}
        </button>
      </div>
    </div>
    {error && <p role="alert">{error}</p>}
  </section>
}

/** 讲解就绪后显示本题真实的步骤总数。 */
function Heading({ count }: { count?: number }) {
  return <div className="row">
    <span className="clip"><Clapperboard size={27} /></span>
    <div><h2>动画讲解</h2><small>{count ? '共 ' + count + ' 步 · 点击步骤可跳转' :
      '用分步动画演示解题过程，看看每一步是怎么算的。'}</small></div>
  </div>
}

/** 图形、条件、公式和步骤进度共用一条以毫秒计的时间轴。 */
function Player({ steps, item, onPlay, blocked, loading }: Omit<Props, 'refresh'> & { steps: Step[] }) {
  const timeline = useMemo(() => {
    let total = 0
    return steps.map(step => {
      const start = total
      const duration = Math.min(30000, 3400 + step.explanation.length * 130 + step.formula.length * 50)
      total += duration
      return { start, duration, end: total, step }
    })
  }, [steps])
  const total = timeline[timeline.length - 1].end
  const [elapsed, seek] = useState(0)
  const position = useRef(0)
  const [playing, play] = useState(!document.hidden && !blocked)
  const [started, setStarted] = useState(false)
  const waiting = !started && loading
  const begin = useEffectEvent(onPlay)
  const index = timeline.findIndex(segment => elapsed < segment.end || segment.end === total)
  const { step, duration, start } = timeline[index]
  const progress = Math.min(1, (elapsed - start) / duration)

  useEffect(() => {
    /** 页面进入后台后暂停，重新可见时等待版本同步与手动续播。 */
    function hide() {
      if (document.hidden) play(false)
    }
    document.addEventListener('visibilitychange', hide)
    return () => document.removeEventListener('visibilitychange', hide)
  }, [])

  useLayoutEffect(() => {
    if (blocked) play(false)
    if (!playing || blocked || waiting) return
    let frame: number
    let previous = performance.now()
    /** 以实际帧时间推进，暂停时取消唯一的帧回调。 */
    function advance(now: number) {
      if (document.hidden) return
      if (!started) {
        setStarted(true)
        begin()
      }
      position.current = Math.min(total, position.current + Math.max(0, now - previous))
      previous = now
      seek(position.current)
      if (position.current < total) frame = requestAnimationFrame(advance)
      else play(false)
    }
    frame = requestAnimationFrame(advance)
    return () => cancelAnimationFrame(frame)
  }, [playing, blocked, waiting, total, started])

  /** 重播从第一帧开始，结束后点击播放也从头开始。 */
  function replay() {
    position.current = 0
    seek(0)
    play(true)
  }

  return <section className="box movie wide">
    <div className="between">
      <Heading count={steps.length} />
      <div className="row">
        <button disabled={blocked || loading} onClick={replay}><RotateCcw size={16} />重播</button>
        <button className="primary" disabled={blocked || loading} onClick={() => {
          if (elapsed >= total) replay()
          else play(!playing)
        }}>{playing ? <><Pause size={17} />暂停</> : <><Play size={17} />播放</>}</button>
      </div>
    </div>
    <div className="stage">
      <Scene item={item} step={step} progress={progress} />
      <div className="desc" aria-live="polite">
        <span className="chapter">第 {index + 1} 步 / 共 {steps.length} 步</span>
        <h3>{step.title}</h3>
        <Markdown source={step.explanation} />
        {step.formula && <div className="equation" style={{ backgroundSize: Math.min(100, progress * 160) + '% 100%' }}>
          <Markdown source={step.formula.includes('$') ? step.formula : '$$' + step.formula + '$$'} />
        </div>}
      </div>
    </div>
    <div className="tracks">
      {timeline.map((segment, i) => <button key={i} aria-current={index === i ? 'step' : undefined}
        onClick={() => { play(false); position.current = segment.start; seek(segment.start) }}>
        <span style={{ width: (i === index ? progress * 100 : i < index ? 100 : 0) + '%' }} />
        {String(i + 1).padStart(2, '0')}　{segment.step.title}
      </button>)}
    </div>
  </section>
}
