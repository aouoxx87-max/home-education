import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { Clapperboard, Pause, Play, RotateCcw, Sparkles, Volume2, VolumeX } from 'lucide-react'
import { DetailError, generateAnimation, type Detail } from '../../api/notebook'
import { publishUpdate } from '../../api/notebookEvents'
import { loadAnimation, type Movie } from './animation'
import { useNarration } from './useNarration'

type Props = {
  item: Detail
  onPlay: () => void
  refresh: () => void
  blocked: boolean
  loading: boolean
}

/** 组件仅在当前题目版本存活，离页或版本变化时释放讲解和未完成请求。 */
export function Lesson({ item, onPlay, refresh, blocked, loading }: Props) {
  const [generated, setGenerated] = useState<string>()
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
      const result = await generateAnimation(item, controller.signal)
      if (controller.signal.aborted) return
      setGenerated(result)
      publishUpdate({ type: 'content', id: item.id })
    } catch (reason) {
      if (controller.signal.aborted) return
      fail(reason instanceof DetailError ? reason.message : '未收到有效讲解，模型可能仍在处理，请稍后手动重试')
      if (reason instanceof DetailError && [404, 409].includes(reason.status)) refresh()
    } finally {
      active.current = null
      if (!controller.signal.aborted) setPending(false)
    }
  }

  const svg = item.svg_animation || generated
  if (svg) return <Player key={svg} svg={svg} onPlay={onPlay} blocked={blocked} loading={loading} />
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

const shell = '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; ' +
  'style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"><style>body{margin:0}svg{display:block}</style><body></body>'

/** 时间、字幕和图元均由同一个 SVG 时钟驱动。加载首帧不改变复习状态。 */
function Player({ svg, onPlay, blocked, loading }: Omit<Props, 'refresh' | 'item'> & { svg: string }) {
  const [movie, setMovie] = useState<Movie>()
  const [failed, fail] = useState(false)
  const [elapsed, seek] = useState(0)
  const [playing, play] = useState(false)
  const started = useRef(false)
  const begin = useEffectEvent(onPlay)
  const cues = movie?.cues ?? []
  const index = cues.filter(cue => cue.begin <= elapsed).length - 1
  const cue = cues[index]
  const narration = useNarration(movie && elapsed < movie.duration ? cue : undefined, playing && !blocked, elapsed)

  useEffect(() => {
    /** 切到后台即停播，返回后先同步内容版本。 */
    function hide() {
      if (document.hidden) play(false)
    }
    document.addEventListener('visibilitychange', hide)
    return () => document.removeEventListener('visibilitychange', hide)
  }, [])

  useLayoutEffect(() => {
    if (blocked) play(false)
    if (!playing || !movie || blocked) return
    const { root, duration } = movie
    const offset = root.getCurrentTime()
    root.unpauseAnimations()
    let frame: number
    /** 只读取浏览器的实际播放位置，首帧推进后才触发复习。 */
    function advance() {
      const time = root.getCurrentTime()
      if (!started.current && time > offset) {
        started.current = true
        begin()
      }
      seek(Math.min(time, duration))
      if (time < duration) frame = requestAnimationFrame(advance)
      else play(false)
    }
    frame = requestAnimationFrame(advance)
    return () => {
      cancelAnimationFrame(frame)
      root.pauseAnimations()
    }
  }, [playing, blocked, movie])

  /** 通过原生 SMIL 跳转，跳步暂停，重播复位。 */
  function jump(time: number, resume = false) {
    narration.reset()
    movie!.root.pauseAnimations()
    movie!.root.setCurrentTime(time)
    seek(time)
    if (playing && resume) movie!.root.unpauseAnimations()
    if (resume && narration.enabled) narration.speak(cues.find(c => c.begin === time), time)
    play(resume)
  }

  const disabled = !movie || blocked || loading
  return <section className="box movie wide">
    <div className="between">
      <Heading count={cues.length} />
      <div className="row playback">
        <button className="voice" role="switch" aria-label="中文语音讲解" aria-checked={narration.enabled}
          onClick={narration.enabled ? narration.disable : narration.enable}>
          {narration.enabled ? <Volume2 /> : <VolumeX />}语音{narration.enabled ? '开' : '关'}
        </button>
        <button disabled={disabled} onClick={() => jump(0, true)}><RotateCcw size={16} />重播</button>
        <button className="primary" disabled={blocked || (!playing && disabled)} onClick={() => {
          if (elapsed >= movie!.duration) jump(0, true)
          else {
            if (!playing && narration.enabled) narration.speak(cue, elapsed)
            play(!playing)
          }
        }}>{playing ? <><Pause size={17} />暂停</> : <><Play size={17} />{elapsed && elapsed < movie!.duration ? '继续播放' : '播放'}</>}</button>
      </div>
    </div>
    {movie && !failed && narration.enabled && <div className="voice-hint" role="status">
      {!cues.length ? '暂无可用讲稿，仍可观看动画' : narration.hint}
      {playing && narration.retry && <>
        <span>{narration.retry}</span>
        <button onClick={narration.enable}>点击开启语音</button>
      </>}
    </div>}
    {failed ? <p role="alert">动画加载失败，请使用支持 SVG 动画的浏览器重新打开详情。</p> :
      <div className={cue ? 'stage' : 'stage solo'}>
        <iframe title="解题动画" tabIndex={-1} sandbox="allow-same-origin" srcDoc={shell}
          onLoad={event => {
            try {
              setMovie(loadAnimation(event.currentTarget, svg))
            } catch {
              fail(true)
            }
          }} />
        {cue && <div className="desc" aria-live={narration.enabled ? 'off' : 'polite'}>
          <span className="chapter">第 {index + 1} 步 / 共 {cues.length} 步</span>
          <p>{cue.text}</p>
        </div>}
      </div>}
    <div className="tracks">
      {cues.map(({ begin }, i) => {
        const end = cues[i + 1]?.begin ?? movie!.duration
        const progress = Math.max(0, Math.min(1, (elapsed - begin) / (end - begin)))
        return <button key={begin} disabled={disabled} aria-current={index === i ? 'step' : undefined}
          onClick={() => jump(begin)}>
          <span style={{ width: progress * 100 + '%' }} />
          第 {i + 1} 步　{begin} 秒
        </button>
      })}
    </div>
  </section>
}
