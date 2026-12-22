import { useEffect, useState } from 'react'
import { api, brief } from '../../../api/math'
import { message, request, type Paper } from '../../../api/papers'
import { Review } from './Review'
import { Upload } from './Upload'
import { QuestionRenderer } from '../QuestionRenderer'
import './papers.css'

export function Papers({
  id,
  onExpired,
  done,
}: {
  id?: string
  onExpired: () => void
  done: (n: number, existing: number) => void
}) {
  const [paper, set] = useState<Paper>(),
    [position, edit] = useState<number>(),
    [selected, pick] = useState<string[]>([]),
    [err, fail] = useState(''),
    [busy, wait] = useState(false),
    [tick, reload] = useState(0)
  useEffect(() => {
    if (!id) return
    let first = true,
      timer = 0
    const ctrl = new AbortController()
    async function load() {
      try {
        const p = await request<Paper>('/' + id, { signal: ctrl.signal })
        if (ctrl.signal.aborted) return
        set(p)
        if (p.stage === 'ready' && first) {
          pick(p.mode === 'single' && p.questions.length === 1 ? [p.questions[0].id] : [])
          first = false
        }
        if (!['ready', 'failed'].includes(p.stage)) timer = window.setTimeout(load, 350)
      } catch (e) {
        if (!ctrl.signal.aborted) fail(message(e, onExpired))
      }
    }
    load()
    return () => {
      ctrl.abort()
      clearTimeout(timer)
    }
  }, [id, onExpired, tick])
  async function retry() {
    try {
      fail('')
      if (paper?.stage === 'failed') await request('/' + id + '/retry', { method: 'POST' })
      reload(tick + 1)
    } catch (e) {
      fail(message(e, onExpired))
    }
  }
  async function collect() {
    if (!paper) return
    wait(true)
    fail('')
    try {
      const r = await api<{ added: number; existing: number }>(`/papers/${id}/mistakes`, {
        questions: paper.questions
          .filter((q) => selected.includes(q.id))
          .map(({ id, versionId }) => ({ id, versionId })),
      })
      done(r.added, r.existing)
    } catch (e) {
      fail(message(e, onExpired))
    } finally {
      wait(false)
    }
  }
  return (
    <main className={'m-wrap with-papers ' + (position === undefined ? 'narrow' : '')}>
      <div className="m-top">
        {position === undefined ? <a href="#math">← 返回历史错题</a> : <span>对照原图 · 校对题目</span>}
        <small>
          {paper?.questions.length ? `✓ ${paper.questions.length} 题已保存` : id ? '识别与勾选' : '上传错题'}
        </small>
      </div>
      {!id ? (
        <Upload
          onExpired={onExpired}
          open={(p) => {
            location.hash = 'math/paper/' + p.id
          }}
        />
      ) : !paper ? (
        <p>
          {err || '正在打开试卷…'} {err && <button onClick={retry}>重试</button>}
        </p>
      ) : position !== undefined ? (
        <Review
          key={paper.id + ':' + position}
          paper={paper}
          initial={position}
          close={(p) => {
            set(p)
            edit(undefined)
          }}
          onExpired={onExpired}
        />
      ) : (
        <section className="m-panel">
          <h1>
            {paper.stage === 'ready'
              ? '哪些题做错了？'
              : paper.stage === 'failed'
                ? '识别未完成'
                : '正在识别试卷'}
          </h1>
          <p>
            {paper.name} ·{' '}
            {paper.stage === 'ready'
              ? '勾选后加入历史错题。未勾选的题仍保留在上传记录。'
              : '每识别一题就保存一题，可以先返回历史错题。'}
          </p>
          {paper.questions.map((q) => (
            <div className="select-row" key={q.id}>
              <input
                type="checkbox"
                aria-label={'选择第 ' + q.number + ' 题'}
                checked={selected.includes(q.id)}
                disabled={busy || paper.stage !== 'ready'}
                onChange={(e) =>
                  pick(e.target.checked ? [...selected, q.id] : selected.filter((k) => k !== q.id))
                }
              />
              <div>
                <strong>第 {q.number} 题</strong>
                <div className="select-preview" aria-label={brief(q.document)}>
                  <QuestionRenderer doc={q.document} />
                </div>
                {q.needsReview && <small className="badge">请先核对识别内容</small>}
              </div>
              <button
                disabled={busy || paper.stage !== 'ready'}
                aria-label={'校对第 ' + q.number + ' 题'}
                onClick={() => edit(q.position)}
              >
                校对
              </button>
            </div>
          ))}
          {err && <p role="alert">{err}</p>}
          {paper.stage === 'failed' && (
            <p role="alert">
              {paper.error} <button onClick={retry}>重试识别</button>
            </p>
          )}
          <div className="m-line actions">
            <a href="#math">稍后再看</a>
            {paper.stage === 'ready' && (
              <button className="m-primary" disabled={!selected.length || busy} onClick={collect}>
                加入历史错题（{selected.length}）
              </button>
            )}
          </div>
        </section>
      )}
    </main>
  )
}
