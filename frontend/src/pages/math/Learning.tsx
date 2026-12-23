import { useEffect, useRef, useState } from 'react'
import { api, blankIds, img, type Item } from '../../api/math'
import { Kite, KiteFigure } from './Kite'
import { QuestionRenderer } from './QuestionRenderer'

function Answer({ q, notify }: { q: Item; notify?: () => void }) {
  const [values, set] = useState<Record<string, string>>({}),
    [msg, say] = useState(''),
    [busy, wait] = useState(false),
    [open, show] = useState(false),
    [solution, explain] = useState('')
  const key = useRef(crypto.randomUUID())
  const touched = useRef(false)
  function feedback(v: string) {
    return v === 'correct'
      ? q.scene === 'original'
        ? '✓ 答对了，已记为已订正。'
        : '✓ 这道练习答对了。'
      : v === 'incorrect'
        ? '还差一点，再试一次。'
        : '本题仅支持自主复习。'
  }
  useEffect(() => {
    const ctrl = new AbortController()
    api<{ answers: Record<string, string>; verdict: string } | null>(
      `/questions/${q.id}/last-attempt?versionId=${q.versionId}`,
      undefined,
      ctrl.signal,
    )
      .then((r) => {
        if (r && !touched.current && !ctrl.signal.aborted) {
          set(r.answers)
          say(feedback(r.verdict))
        }
      })
      .catch(() => {})
    return () => ctrl.abort()
  }, [q.id, q.versionId])
  async function check() {
    if (blankIds(q.document).some((k) => !values[k]?.trim())) {
      say('请先填写所有空位')
      return
    }
    try {
      wait(true)
      const r = await api<{ verdict: string }>(`/questions/${q.id}/attempts`, {
        versionId: q.versionId,
        submissionId: key.current,
        answers: values,
      })
      say(feedback(r.verdict))
      if (r.verdict === 'correct') notify?.()
    } catch (e) {
      say((e as Error).message)
    } finally {
      wait(false)
    }
  }
  async function toggle() {
    if (open) {
      show(false)
      return
    }
    try {
      if (!solution)
        explain((await api<{ text: string }>(`/questions/${q.id}/explanation?versionId=${q.versionId}`)).text)
      show(true)
    } catch (e) {
      say((e as Error).message)
    }
  }
  return (
    <section className="m-panel answer">
      <div className="m-line">
        {q.scene === 'similar' ? (
          <strong className="tag">练一练 {q.number.padStart(2, '0')}</strong>
        ) : (
          <>
            <h2>{q.geometry ? '风筝的面积' : `第 ${q.number} 题`}</h2>
            <span className="tag">{q.category}</span>
          </>
        )}
      </div>
      <QuestionRenderer
        doc={q.document}
        values={values}
        change={(id, v) => {
          touched.current = true
          set({ ...values, [id]: v })
          key.current = crypto.randomUUID()
          say('')
        }}
      />
      {q.geometry && !q.document.blocks.some((b) => b.kind === 'image') && <KiteFigure g={q.geometry} />}
      {q.snapshot && (
        <details className="source">
          <summary>查看原题截图</summary>
          <img src={img(q.snapshot)} alt="保存的原题截图" />
        </details>
      )}
      <div role="status" className="feedback">
        {msg || (!q.canCheck ? '暂无可信答案，请对照原题自主复习。' : '')}
      </div>
      <div className="m-line actions">
        <button onClick={toggle}>{open ? '收起讲解' : '看讲解'} ﹀</button>
        <button className="m-primary" disabled={busy || !q.canCheck} onClick={check}>
          {q.scene === 'similar' ? '核对练习' : '核对答案'}
        </button>
      </div>
      {open && <p className="solution">{solution}</p>}
    </section>
  )
}

type Batch = { status: 'running' | 'ready' | 'failed'; message: string; items: Item[] }
function Similar({ q }: { q: Item }) {
  const [open, show] = useState(false),
    [items, set] = useState<Item[]>([]),
    [bid, batch] = useState(''),
    [busy, wait] = useState(false),
    [err, fail] = useState('')
  const key = useRef(crypto.randomUUID())
  async function start() {
    show(true)
    if (items.length || busy) return
    wait(true)
    fail('')
    try {
      const r = await api<{ batchId: string }>(`/questions/${q.id}/similar`, {
        versionId: q.versionId,
        requestId: key.current,
      })
      batch(r.batchId)
    } catch (e) {
      wait(false)
      fail((e as Error).message)
    }
  }
  useEffect(() => {
    if (!bid) return
    const ctrl = new AbortController()
    let timer = 0
    async function poll() {
      try {
        const r = await api<Batch>('/similar/' + bid, undefined, ctrl.signal)
        if (ctrl.signal.aborted) return
        if (r.status === 'running') timer = window.setTimeout(poll, 600)
        else {
          wait(false)
          batch('')
          if (r.status === 'ready') set(r.items)
          else {
            fail(r.message)
            key.current = crypto.randomUUID()
          }
        }
      } catch (e) {
        if (!ctrl.signal.aborted) {
          fail((e as Error).message)
          wait(false)
          batch('')
        }
      }
    }
    poll()
    return () => {
      ctrl.abort()
      clearTimeout(timer)
    }
  }, [bid])
  return (
    <section className="similar">
      <div className="pick">
        <button onClick={() => (open ? show(false) : start())}>
          {open ? '收起类似题目 ↑' : items.length ? '展开类似题目 ↓' : '✧　生成类似题目'}
        </button>
        <small>{items.length ? '3 道同类题 · 练习结果单独记录' : '同一个知识点，换个条件练一练'}</small>
      </div>
      <div hidden={!open}>
        {busy && <p role="status">正在生成并复核三道练习…</p>}
        {err && (
          <p role="alert">
            {err} <button onClick={start}>重试生成</button>
          </p>
        )}
        <div className="m-grid">
          {items.map((item) => (
            <Answer key={item.id} q={item} />
          ))}
        </div>
      </div>
    </section>
  )
}
export function Learning({ id, onCorrect }: { id: string; onCorrect: () => void }) {
  const [q, set] = useState<Item>(),
    [err, fail] = useState('')
  useEffect(() => {
    const ctrl = new AbortController()
    api<Item>('/questions/' + id, undefined, ctrl.signal)
      .then(set)
      .catch((e) => {
        if (!ctrl.signal.aborted) fail(e.message)
      })
    return () => ctrl.abort()
  }, [id])
  return (
    <main className="m-wrap">
      <div className="m-top">
        <a href="#math">← 返回历史错题</a>
        <small>{q && `数学　/　${q.topic}${q.geometry ? `　/　第 ${q.number} 题` : ''}`}</small>
      </div>
      {err ? (
        <p role="alert">{err}</p>
      ) : q ? (
        <>
          <div className="learn-grid">
            <Answer q={q} notify={onCorrect} />
            {q.geometry ? (
              <Kite
                g={q.geometry}
                focus={() => document.querySelector<HTMLInputElement>('.answer input')?.focus()}
              />
            ) : (
              <section className="m-panel">
                <h2>一步一步读题</h2>
                <p>先在题目中找出已知条件，想一想问题要求什么。</p>
                {q.snapshot && <img className="original" src={img(q.snapshot)} alt="原题分步复习" />}
                <small>这道题暂无已核对的互动模板。</small>
              </section>
            )}
          </div>
          <Similar q={q} />
        </>
      ) : (
        <p>正在加载题目…</p>
      )}
    </main>
  )
}
