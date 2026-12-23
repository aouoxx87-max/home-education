import { useEffect, useState } from 'react'
import { api, brief } from '../../../api/math'
import { asset, message, request, type Box, type Paper } from '../../../api/papers'
import { Dialog } from '../../../components/dialog'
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
    [tick, reload] = useState(0), [confirmRetry, showRetry] = useState(false)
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
      if (paper && confirmRetry) {
        wait(true)
        await request('/' + id + '/retry', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ attempt: paper.attempt, consent: 'send-to-ark' }) })
        showRetry(false)
      }
      reload(tick + 1)
    } catch (e) {
      fail(message(e, onExpired))
      showRetry(false)
    } finally { wait(false) }
  }
  async function supplement() {
    if (!paper) return
    wait(true)
    try {
      const p = await request<Paper>('/' + id + '/questions', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({count:paper.questions.length}) })
      set(p); edit(p.questions.length - 1)
    } catch(e) { fail(message(e,onExpired)) } finally { wait(false) }
  }
  async function moveQuestion(qid: string, direction: -1 | 1) {
    if (!paper) return
    wait(true)
    try { set(await request<Paper>('/' + id + '/order', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({order:paper.questions.map(q=>q.id),id:qid,direction})})) }
    catch(e) { fail(message(e,onExpired)) } finally { wait(false) }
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
          <p>火山方舟 · 第 {paper.attempt} 次识别{paper.elapsed > 0 ? ` · ${paper.elapsed} 秒` : ''}　<a href={asset(paper.id)} target="_blank" rel="noreferrer">查看定向原图</a></p>
          {paper.warnings.map((w,i) => <p key={i} className="notice caution">{w}</p>)}
          {paper.alternatives.map(a => <details key={`${a.attempt}:${a.ordinal}`} className="notice"><summary>第 {a.attempt} 次候选 · {a.editor.number || '无题号'}（未覆盖原记录）</summary>
            <p>请与下方现有记录对照。需要采用时请人工校对或补题。</p>
            {a.editor.blocks.map((b,i)=>b.kind === 'figure' ? <RegionCrop key={i} id={paper.id} box={b.box}/> : <p key={i}>{b.text}</p>)}
          </details>)}
          {paper.questions.map((q,index) => (
            <div className="select-row" key={q.id}>
              <input
                type="checkbox"
                aria-label={'选择第 ' + q.number + ' 题'}
                checked={selected.includes(q.id)}
                disabled={busy || !['ready','failed'].includes(paper.stage)}
                onChange={(e) =>
                  pick(e.target.checked ? [...selected, q.id] : selected.filter((k) => k !== q.id))
                }
              />
              <div>
                <strong>第 {q.number || '？'} 题</strong>　<small>{q.source === 'manual' ? '人工校对版本' : '方舟自动结果'}</small>
                <div className="select-preview" aria-label={brief(q.document)}>
                  <QuestionRenderer doc={q.document} />
                </div>
                {paper.questions.length > 1 && ['ready','failed'].includes(paper.stage) && <div><button disabled={busy || index === 0} aria-label={'提前第 '+q.number+' 题'} onClick={()=>moveQuestion(q.id,-1)}>提前</button><button disabled={busy || index === paper.questions.length-1} aria-label={'推后第 '+q.number+' 题'} onClick={()=>moveQuestion(q.id,1)}>推后</button></div>}
                {q.needsReview && <small className="badge">请先核对识别内容</small>}
              </div>
              <button
                disabled={busy || !['ready','failed'].includes(paper.stage)}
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
              {paper.error}。原图已保留。{paper.retry_after * 1000 > Date.now() && `请在 ${new Date(paper.retry_after * 1000).toLocaleTimeString()} 后重试。`}
            </p>
          )}
          {['ready','failed'].includes(paper.stage) && <div className="m-line actions"><button disabled={busy} onClick={supplement}>手动补题</button><button disabled={busy} onClick={() => showRetry(true)}>重试识别</button></div>}
          {confirmRetry && <Dialog title="确认再次发送这张试卷？" onClose={() => showRetry(false)}><img className="full-page" src={asset(paper.id)} alt="本次重试的图片"/><p>仅这张图片将再次发送至火山方舟。请先核对已遮挡姓名、学校等个人信息。人工版本不会被覆盖。</p><button disabled={busy} onClick={()=>showRetry(false)}>取消</button><button disabled={busy} onClick={retry}>确认发送至方舟重试</button></Dialog>}
          <div className="m-line actions">
            <a href="#math">稍后再看</a>
            {['ready','failed'].includes(paper.stage) && (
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

function RegionCrop({id,box:[l,t,r,b]}:{id:string;box:Box}) {
  const [ratio,setRatio]=useState(1)
  return <div style={{overflow:'hidden', maxWidth:300, aspectRatio:ratio*(r-l)/(b-t)}}><img src={asset(id)} alt="候选原图裁片" onLoad={e=>setRatio(e.currentTarget.naturalWidth/e.currentTarget.naturalHeight)} style={{display:'block',width:100/(r-l)+'%',maxWidth:'none', transform:`translate(${-100*l}%,${-100*t}%)`}}/></div>
}
