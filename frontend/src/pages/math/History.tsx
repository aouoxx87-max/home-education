import { useEffect, useState } from 'react'
import { api, brief, img, type Feed } from '../../api/math'
import { message, request, type Recent } from '../../api/papers'
import { Formula } from './QuestionRenderer'
import { KiteFigure } from './Kite'

export type HistoryMemory = {
  status: string
  topic: string
  y: number
  pages: number
  notice: string
  last?: string
}
export function History({
  memory,
  onExpired,
  more,
}: {
  memory: HistoryMemory
  onExpired: () => void
  more: (s: 'practice' | 'exams') => void
}) {
  const [status, filter] = useState(memory.status),
    [topic, choose] = useState(memory.topic),
    [feed, set] = useState<Feed>(),
    [recent, records] = useState<Recent[]>(),
    [recordsOpen, showRecords] = useState(false),
    [err, fail] = useState(''),
    [busy, wait] = useState(false),
    [tick, reload] = useState(0),
    [notice, say] = useState(memory.notice)
  useEffect(() => {
    const ctrl = new AbortController()
    set(undefined)
    fail('')
    const load = async () => {
      const path = `/mistakes?status=${status}&topic=${encodeURIComponent(topic)}`
      let f = await api<Feed>(path, undefined, ctrl.signal)
      for (let i = 1; i < memory.pages && f.next; i++) {
        const next = await api<Feed>(path + '&cursor=' + f.next, undefined, ctrl.signal)
        f = { ...next, items: [...f.items, ...next.items] }
      }
      const uploads=await request<Recent[]>('', {signal:ctrl.signal})
      if (!ctrl.signal.aborted) {
        records(uploads)
        set(f)
        requestAnimationFrame(() => window.scrollTo(0, memory.y))
      }
    }
    load().catch((e) => {
      if (!ctrl.signal.aborted) fail(message(e, onExpired))
    })
    return () => ctrl.abort()
  }, [status, topic, tick, memory, onExpired])
  function change(s: string, t: string) {
    memory.y = 0
    memory.pages = 1
    memory.status = s
    memory.topic = t
    memory.notice = ''
    say('')
    filter(s)
    choose(t)
  }
  async function next() {
    if (!feed?.next) return
    wait(true)
    try {
      const f = await api<Feed>(
        `/mistakes?status=${status}&topic=${encodeURIComponent(topic)}&cursor=${feed.next}`,
      )
      set({ ...f, items: [...feed.items, ...f.items] })
      memory.pages++
    } catch (e) {
      fail(message(e, onExpired))
    } finally {
      wait(false)
    }
  }
  const pending = recent?.find((r) => r.stage !== 'ready' || r.pending)
  return (
    <main className="m-wrap history">
      <div className="m-top">
        <strong>
          星芽学园　<span>/ 数学</span>
        </strong>
        <div className="pick">
          <details className="more">
            <summary>更多</summary>
            <div>
              <button onClick={() => more('practice')}>最近练习</button>
              <button onClick={() => more('exams')}>近期考试</button>
              <button aria-expanded={recordsOpen} aria-controls="paper-records" onClick={e => {
                showRecords(!recordsOpen)
                e.currentTarget.closest('details')!.open = false
              }}>上传记录</button>
            </div>
          </details>
          <a className="m-primary" href="#math/upload">
            ＋ 上传错题
          </a>
        </div>
      </div>
      {recordsOpen && <section className="m-panel paper-records" id="paper-records" aria-label="原试卷上传记录">
        <div className="bar m-line"><h2>原试卷上传记录</h2><button onClick={() => showRecords(false)}>收起</button></div>
        {!recent && <p>{err ? '试卷记录加载失败' : '正在加载…'}</p>}
        {recent?.length === 0 && <p>暂无试卷记录</p>}
        {recent?.map(p => <a key={p.id} href={'#math/paper/' + p.id}>
          <strong>{p.name}</strong><small>{p.stage === 'ready' ? `${p.total} 题 · ${p.pending} 题待校对` : p.stage === 'failed' ? '识别未完成' : '查看进度'} →</small>
        </a>)}
      </section>}
      <div className="title-row">
        <h1>历史错题</h1>
        <small>{feed ? `共 ${feed.total} 题` : '正在加载…'}</small>
      </div>
      <div className="m-line controls">
        <div className="pick">
          {['全部', '待订正', '已订正'].map((v, i) => {
            const key = ['all', 'pending', 'corrected'][i]
            return (
              <button key={v} aria-pressed={status === key} onClick={() => change(key, topic)}>
                {v}
              </button>
            )
          })}
          <details>
            <summary>知识点</summary>
            <select aria-label="筛选知识点" value={topic} onChange={(e) => change(status, e.target.value)}>
              <option value="">全部知识点</option>
              {feed?.topics.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </details>
        </div>
        <small>最近收录优先</small>
      </div>
      {notice && (
        <p className="m-note" role="status">
          {notice} <button onClick={() => change('all', '')}>查看全部</button>
        </p>
      )}
      {err && (
        <p role="alert">
          {err} <button onClick={() => reload(tick + 1)}>重新加载</button>
        </p>
      )}
      {feed && (
        <div className="m-grid">
          {feed.items.map((q) => {
            const figure = q.document.blocks.find((b) => b.kind === 'image'),
              formula = q.document.blocks.find((b) => b.kind === 'formula')
            return (
              <a
                className="question-card"
                key={q.id}
                href={'#math/question/' + q.id}
                onClick={() => {
                  memory.y = window.scrollY
                  memory.last = q.id
                }}
              >
                <div className="m-line">
                  <span className={'badge ' + (q.corrected ? 'ok' : '')}>
                    {q.corrected ? '✓ 已订正' : '待订正'}
                  </span>
                  <small>第 {q.number} 题</small>
                </div>
                <div className="card-art">
                  {q.geometry ? (
                    <KiteFigure g={q.geometry} />
                  ) : figure?.kind === 'image' ? (
                    <img src={img(figure.assetId)} alt="题目配图" />
                  ) : formula && formula.kind !== 'image' ? (
                    <Formula
                      value={formula.nodes.map((n) => (n.kind === 'blank' ? '?' : n.value)).join('')}
                    />
                  ) : q.snapshot ? (
                    <img src={img(q.snapshot)} alt="原题截图" />
                  ) : (
                    '数学 · 读题'
                  )}
                </div>
                <h2>{q.geometry ? '风筝的面积' : `${q.topic} · ${q.category}`}</h2>
                <p>{brief(q.document)}</p>
                <div className="card-foot">
                  {q.topic} · {q.addedAt.slice(0, 10)} <b>→</b>
                </div>
              </a>
            )
          })}
        </div>
      )}
      {feed?.next && (
        <button disabled={busy} onClick={next}>
          加载更多
        </button>
      )}
      {feed && !feed.total && (
        <div className="m-panel empty">
          <h2>
            {status !== 'all' || topic
              ? '没有符合筛选条件的题目'
              : pending
                ? '有一份试卷等你核对'
                : '从第一道错题开始'}
          </h2>
          <p>在这里留下值得再想一遍的数学题。</p>
          {status !== 'all' || topic ? (
            <button onClick={() => change('all', '')}>清空筛选</button>
          ) : (
            <a className="m-primary" href={pending ? '#math/paper/' + pending.id : '#math/upload'}>
              {pending ? '继续核对' : '上传第一道错题'}
            </a>
          )}
        </div>
      )}
      {pending && !!feed?.total && (
        <a className="resume" href={'#math/paper/' + pending.id}>
          继续核对 · {pending.name} →
        </a>
      )}
    </main>
  )
}
