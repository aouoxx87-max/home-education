import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, ChevronDown, ChevronUp, Expand, Image, ListOrdered, RefreshCw, ScanText } from 'lucide-react'
import type { Cut, Item, Region } from '../../api/multi'
import { Dialog } from '../../components/dialog'
import { Markdown } from '../review/Markdown'
import { ConfirmImage, crop, Preview } from './Canvas'
import { Sheet } from './Sheet'
import { useMulti } from './useMulti'
import './multi.css'

type Draft = { attempt: number; regions: Region[] }

/** 无有效编号时不发起任何请求。 */
export default function Multi({ parent }: { parent: number | null }) {
  return parent ? <Workspace parent={parent} /> : <main className="unavailable">
    <h1>多题截图编号无效</h1><a href="#upload">返回上传页</a>
  </main>
}

/** 在只读快照之上保留本页的选题、调整和预览。 */
function Workspace({ parent }: { parent: number }) {
  const { image, page, busy, progress, warning, problem, refresh, send } = useMulti(parent)
  const [active, setActive] = useState(0)
  const [mistakes, setMistakes] = useState(false)
  const [omitted, setOmitted] = useState<Set<number>>(new Set())
  const [folded, setFolded] = useState<Set<number>>(new Set())
  const [changes, setChanges] = useState<Record<number, Draft>>({})
  const [edit, setEdit] = useState<Draft>()
  const [view, setView] = useState<number>()
  const [cuts, setCuts] = useState<Cut[]>()
  const [preparing, setPreparing] = useState(false)
  const [error, setError] = useState('')
  const preparingRef = useRef(false)
  const alive = useRef(false)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const rows = (page?.questions ?? []).map((row, i) => {
    const draft = i === active && edit ? edit : changes[i]
    return draft?.attempt === row.attempt && !row.status ? { ...row, regions: draft.regions } : row
  })
  const visible = rows.map((_, i) => i).filter(i => !mistakes || rows[i].hasMistakeMark)
  const eligible = visible.filter(i => !rows[i].attempt && rows[i].regions.length)
  const selected = eligible.filter(i => !omitted.has(i))
  const all = eligible.length > 0 && eligible.length === selected.length
  const locked = busy || preparing || !!problem
  const ready = page?.phase === 'ready'
  const splitting = page?.phase === 'processing' || (busy && !ready)
  const count = rows.filter(q => q.status === 2).length

  /** 定位时展开对应卡片，从筛选外的题框进入时恢复全部。 */
  function locate(i: number, fromSheet = false) {
    if (edit) return
    if (mistakes && !rows[i].hasMistakeMark) setMistakes(false)
    setActive(i)
    const next = new Set(folded)
    next.delete(i)
    setFolded(next)
    if (!fromSheet && window.matchMedia('(max-width: 920px)').matches)
      document.querySelector('.multi .pane')?.scrollIntoView({ block: 'nearest' })
    if (fromSheet) requestAnimationFrame(() =>
      document.getElementById('split-row-' + i)?.scrollIntoView({ block: 'nearest' }))
  }

  function choose(indices: number[], enabled: boolean) {
    const next = new Set(omitted)
    for (const i of indices) {
      if (enabled) next.delete(i)
      else next.add(i)
    }
    setOmitted(next)
  }

  function adjust(i: number) {
    locate(i)
    setEdit({ attempt: rows[i].attempt, regions: rows[i].regions })
    setError('')
    window.scrollTo({ top: 0 })
  }

  /** 按阅读顺序逐份生成最终裁图，用户确认之前不发出请求。 */
  async function prepare(indices: number[]) {
    if (!image || preparingRef.current || locked || edit || !indices.length) return
    preparingRef.current = true
    setPreparing(true)
    setError('')
    const next: Cut[] = []
    try {
      for (const i of indices) {
        if (!alive.current) return
        const row = rows[i]
        next.push(await crop(image, i, row.attempt, row.regions))
      }
      if (alive.current) setCuts(next)
    } catch (reason) {
      setError('第 ' + (indices[next.length] + 1) + ' 题' + (reason instanceof Error ? reason.message : '无法裁切'))
    } finally {
      preparingRef.current = false
      setPreparing(false)
    }
  }

  const outdated = cuts?.some(cut => rows[cut.position]?.attempt !== cut.attempt || rows[cut.position]?.status !== 0)
  const editing = !!edit && edit.attempt === rows[active]?.attempt && !rows[active]?.status
  useEffect(() => {
    if (edit && !editing) setEdit(undefined)
  }, [edit, editing])

  return <main className="multi">
    <div className="between pageHead">
      <div className="inline">
        <a className="back" aria-label="返回上传页" href="#upload"><ArrowLeft size={19} /></a>
        <h1>多题识别</h1>
        <span className="pend">{splitting ? '正在分题' : !ready ? '待分题' :
          busy || rows.some(q => q.status === 1) ? '识别中' : count === rows.length ? '已入库' : '待确认分题'}</span>
      </div>
      <div className="inline summary" aria-live="polite">
        {ready && <span>识别出 <b>{rows.length}</b> 题<span className="sep" />已选 <b>{selected.length}</b> 题</span>}
        <button className="tool" title="刷新分题状态" disabled={busy || preparing}
          onClick={() => image ? void refresh() : location.reload()}><RefreshCw size={17} /></button>
      </div>
    </div>
    {(problem || warning || error) && <p role="alert">{problem || warning || error}</p>}
    {!image && !problem && <p role="status">正在读取多题截图…</p>}
    {image && <div className="workspace">
      <Sheet image={image} parent={parent} rows={rows} selected={selected} current={active}
        editing={editing} locked={locked || !!rows[active]?.status}
        focus={i => locate(i, true)} expand={() => setView(-1)} edit={() => adjust(active)}
        change={regions => setEdit({ attempt: rows[active].attempt, regions })}
        stop={save => {
          if (save && edit) setChanges({ ...changes, [active]: edit })
          setEdit(undefined)
        }} />
      <div className="results">
        <div className="between resHead">
          <div className="inline"><ListOrdered size={19} /><h2>分题结果</h2></div>
          {ready && <div className="inline">
            <button className="filter" aria-pressed={mistakes} disabled={editing || busy}
              onClick={() => {
                setMistakes(!mistakes)
                if (!mistakes) setActive(rows.findIndex(q => q.hasMistakeMark))
                else if (active < 0) setActive(0)
              }}>{mistakes ? '查看全部' : '只看错题'}</button>
            <label><input type="checkbox" disabled={!eligible.length || locked || editing}
              ref={el => { if (el) el.indeterminate = !all && selected.length > 0 }}
              checked={all} onChange={() => choose(eligible, !all)} />全选</label>
          </div>}
        </div>
        {!ready && page && <section className="start">
          <ScanText size={39} />
          <h2>{splitting ? '正在查找题目和位置…' : page.phase === 'failed' ? '分题未完成' : '从原图中找出每一道题'}</h2>
          <p>开始分题会将这张完整截图发送至方舟，可能产生模型费用。请先确认图片中没有个人信息。</p>
          <button className="primary" disabled={locked || splitting} onClick={() => void send()}>
            {splitting ? '分题中…' : page.phase === 'failed' ? '重新分题' : '开始分题'}
          </button>
        </section>}
        {ready && page.quality !== 'clear' && <p className="notice">{page.quality === 'blurry' ?
          '原图较模糊，请核对题干和题框。' : '原图可能不完整，请核对是否漏题或截断。'}</p>}
        {mistakes && <p className="notice">{visible.length ?
          '只显示有明显批改痕迹的题目。全选和确认仅针对当前筛选结果。' : '未发现明显错题标记，可切回全部题目。'}</p>}
        {visible.map(i => {
          const row = rows[i], job = progress[i]
          const done = row.status === 2 || !!job?.origin
          const failed = !row.status && !!row.attempt
          const open = !folded.has(i)
          return <article id={'split-row-' + i} key={i} onClick={e => {
              if (!(e.target as HTMLElement).closest('button,input,a')) locate(i)
            }}
            className={['result', active === i && 'current', row.hasMistakeMark && 'mistake',
              !selected.includes(i) && !row.attempt && 'unselected'].filter(Boolean).join(' ')}>
            <div className="between rtop">
              <div className="inline">
                {!row.attempt && <input type="checkbox" aria-label={`选择第 ${i + 1} 题`}
                  checked={selected.includes(i)} disabled={locked || editing || !row.regions.length}
                  onChange={e => choose([i], e.target.checked)} />}
                <button disabled={editing} onClick={() => locate(i)}><strong>第 {i + 1} 题</strong></button>
                {row.label && <span className="info">原题号 {row.label}</span>}
                <Badges row={row} />
              </div>
              <button className="tool" aria-expanded={open} aria-label={`展开或收起第 ${i + 1} 题`}
                onClick={e => {
                  e.stopPropagation()
                  const next = new Set(folded)
                  if (open) next.add(i)
                  else next.delete(i)
                  setFolded(next)
                }}>{open ? <ChevronUp size={17} /> : <ChevronDown size={17} />}</button>
            </div>
            {open && <div className="qbody">
              {row.section && <span className="info">{row.section}</span>}
              {row.text.trim() ? <Markdown source={row.text} /> : <p>题干未辨清，请对照原图。</p>}
              {row.regions.length ? <button className="pic" onClick={() => { locate(i); setView(i) }} aria-label={`放大第 ${i + 1} 题`}>
                <Preview image={image} regions={row.regions} small /><Expand size={15} />
              </button> : <p className="notice">未定位到题目，请先手动补框。</p>}
              {!row.status && !editing && <button className="link" disabled={locked}
                onClick={() => adjust(i)}>{row.regions.length ? '调整题框' : '手动补框'}</button>}
            </div>}
            {(job || row.attempt > 0) && <div className="between outcome" role="status">
              <span>{done ? '已入库' : job?.label || (failed ? '未入库，可手动重试' : '识别中…')}</span>
              {done ? <a href={'#review?origin_id=' + (job?.origin ?? row.origin_id)}>查看题目</a>
                : failed && <button className="link" disabled={locked || editing || !row.regions.length}
                  onClick={() => void prepare([i])}>重试本题</button>}
            </div>}
          </article>
        })}
      </div>
    </div>}
    {ready && <div className="bottom between">
      <div className="inline chips">
        {selected.length ? <>已选题目 {selected.map(i => <button className="chip" disabled={editing}
          key={i} onClick={() => locate(i, true)}>{i + 1}</button>)}</> : count ? '已入库 ' + count + ' 题' : '请至少选择一道题'}
      </div>
      <div className="inline">
        <a className="secondary" href="#upload">返回上传页</a>
        <button className="primary" disabled={!selected.length || editing || locked}
          onClick={() => void prepare(selected)}><Check size={17} />
          {preparing ? '裁切中…' : busy ? '提交中…' : `确认分题（${selected.length}）`}</button>
      </div>
    </div>}
    {view !== undefined && image && <Dialog title={view < 0 ? '多题截图 · 原图' : `第 ${view + 1} 题`} onClose={() => setView(undefined)}>
      <div className="preview"><Preview image={image} regions={view < 0 ? undefined : rows[view].regions} /></div>
    </Dialog>}
    {cuts && <Dialog title={`分题预览 · ${cuts.length} 题`} onClose={() => setCuts(undefined)}>
      <div className="preview">{cuts.map(cut => <div key={cut.position}>
        <strong>第 {cut.position + 1} 题</strong><ConfirmImage cut={cut} />
      </div>)}</div>
      <p>{outdated ? '题目进度已变化，请关闭后重新选择。' :
        '确认后将逐题发送以上裁切图至方舟识别、按需配图并保存，可能产生多次模型费用。请核对题框和个人信息。'}</p>
      <div className="between">
        <button className="link" onClick={() => setCuts(undefined)}>继续调整</button>
        <button className="primary" disabled={locked || outdated} onClick={() => {
          setCuts(undefined)
          void send(cuts)
        }}>确认识别并保存</button>
      </div>
    </Dialog>}
  </main>
}

/** 仅展示模型明确给出的标志。 */
function Badges({ row }: { row: Item }) {
  return <>
    {row.hasFigure && <span className="badge"><Image size={13} />含配图</span>}
    {row.hasMistakeMark && <span className="badge red">错题标记</span>}
    {row.isListening && <span className="badge">听力</span>}
    {row.unclear && <span className="badge">字迹不清</span>}
    {row.partial && <span className="badge">题目截断</span>}
  </>
}
