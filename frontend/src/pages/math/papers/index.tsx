import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, ChevronRight, CircleCheck, Clock3, CloudCheck, LoaderCircle, ScanLine } from 'lucide-react'
import { asset, message, pending, request, type Paper, type Question } from '../../../api/papers'
import { Upload } from './Upload'
import { Preview } from './Preview'
import { Review } from './Review'
import './papers.css'

export function Papers({ onExpired }: { onExpired: () => void }) {
  const [paper, setPaper] = useState<Paper>()
  const [position, setPosition] = useState<number>()
  const [error, setError] = useState('')

  useEffect(() => {
    if (!paper || paper.stage === 'ready' || paper.stage === 'failed' || error) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      request<Paper>('/' + paper.id, { signal: controller.signal })
        .then(setPaper)
        .catch(e => { if (!controller.signal.aborted) setError(message(e, onExpired)) })
    }, paper.stage === 'layout' || paper.stage === 'read' ? 80 : 250)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [paper, error, onExpired])

  async function retry() {
    if (!paper) return
    try {
      setError('')
      await request('/' + paper.id + '/retry', { method: 'POST' })
      setPaper(await request<Paper>('/' + paper.id))
    } catch (e) {
      setError(message(e, onExpired))
    }
  }

  if (!paper) return <Upload onExpired={onExpired} open={(data, resume) => {
    setPaper(data)
    if (resume && data.stage === 'ready') setPosition(pending(data)[0]?.position)
  }} />

  if (position !== undefined) return <Review paper={paper} initial={position} onExpired={onExpired}
    close={latest => { setPaper(latest); setPosition(undefined) }} />

  const ready = paper.stage === 'ready'
  const remaining = pending(paper)
  const back = () => { setError(''); setPaper(undefined) }
  if (error || paper.stage === 'failed') return <section className="paper sheet failed">
    <h1>{error ? '加载中断' : '识别失败'}</h1>
    <p role="alert">{error || paper.error}</p>
    <button className="outlined" onClick={back}>返回上传</button>
    <button className="primary" onClick={retry}>重试</button>
  </section>

  return <>
    <Progress paper={paper} />
    <div className="split">
      <Preview paper={paper} select={ready ? setPosition : undefined} />
      <section className="paper sheet results">
        <div className="bar">
          <h2>{ready ? '已识别 ' + paper.questions.length + ' 题' : paper.boxes.length ? '已分出 ' + paper.boxes.length + ' 道题' : '分题列表'}</h2>
          {ready && <span className="pill">{remaining.length ? remaining.length + ' 题待校对' : '全部已校对'}</span>}
        </div>
        <div className="scroll-list">
          {!paper.boxes.length && <div className="waiting"><ScanLine size={52} />正在分析试卷版面…</div>}
          {paper.boxes.map((_, i) => <ResultRow key={i} index={i} ready={ready} question={paper.questions[i]}
            active={i === paper.questions.length} id={paper.id} select={setPosition} />)}
        </div>
        {ready ? <footer>
          <p>每题已单独保存，可随时返回校对</p>
          <div className="bar end">
            <button className="outlined" onClick={back}>{remaining.length ? '稍后校对' : '返回上传'}</button>
            <button className="primary" onClick={() => setPosition(remaining[0]?.position ?? 0)}>
              {remaining.length === paper.questions.length ? '开始校对' : remaining.length ? '继续校对' : '查看题目'}<ArrowRight />
            </button>
          </div>
        </footer> : <button className="notice" onClick={back}><ArrowLeft size={18} />返回上传，识别完成后将自动保存</button>}
      </section>
    </div>
  </>
}

function Progress({ paper }: { paper: Paper }) {
  const done = paper.stage === 'ready'
  const step = done ? 4 : paper.stage === 'correct' ? 0 : paper.stage === 'layout' ? 1 : paper.questions.length === paper.boxes.length ? 3 : 2
  const percent = step === 2 ? 50 + Math.floor(25 * paper.questions.length / paper.boxes.length) : step * 25
  return <section className="paper sheet summary">
    <div className="bar">
      <div><h1>{done ? '识别结果' : '正在识别试卷'}</h1><p>{paper.name} · 共 1 页</p></div>
      {done ? <strong className="saved"><CloudCheck size={34} />已自动保存</strong> :
        <div className="meter"><progress value={percent} max={100} />{percent}%</div>}
    </div>
    <div className="steps">
      {['照片校正', '版面分题', '图文识别', '逐题保存'].map((name, i) =>
        <span key={name} className={step > i ? 'done' : step === i ? 'current' : ''}>
          {step > i ? <CircleCheck /> : step === i ? <ScanLine /> : <Clock3 />}{name}
        </span>)}
    </div>
  </section>
}

interface RowProps {
  question?: Question
  ready: boolean
  index: number
  active: boolean
  id: string
  select: (position: number) => void
}

function ResultRow({ question, ready, index, active, id, select }: RowProps) {
  const uncertain = question?.blocks.some(b => b.kind !== 'figure' && b.uncertain.length)
  const figures = question?.blocks.filter(b => b.kind === 'figure') ?? []
  return <button className={'result-row' + (active ? ' reading' : '')} disabled={!ready} onClick={() => select(index)}>
    <strong>{String(question?.number ?? index + 1).padStart(2, '0')}</strong>
    <span className="pill" data-kind={question?.category}>{question?.category ?? '　　'}</span>
    <span className="snippet">
      {!ready && <span className={question ? 'saved' : ''}>{question ? <><Check />已识别</> : active ? <><LoaderCircle className="spin" />正在识别图文</> : <><Clock3 />等待识别</>}</span>}
      {ready && question?.confirmed && <small className="saved">已校对</small>}
      {ready && uncertain && !question?.confirmed && <small className="warn">需核对</small>}
      {question && <>
        <span className="excerpt">{question.blocks.map(b => b.kind === 'text' || b.kind === 'formula' ? b.text : '').join(' ')}</span>
        <span className="choices">{question.blocks.map(b => b.kind === 'option' ? b.text : '').filter(Boolean).join('　')}</span>
        {!!figures.length && <span className="mini"><img src={asset(id, figures[0].file)} alt="题目配图" />配图 {figures.length} 张</span>}
      </>}
    </span>
    {ready && <ChevronRight size={19} />}
  </button>
}
