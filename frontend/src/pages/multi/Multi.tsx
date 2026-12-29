import { chargedRetry } from '../../api/request'
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, ChevronDown, ChevronUp, CircleX, Expand, Image, ListOrdered, RefreshCw, ScanText } from 'lucide-react'
import type { Cut, Item, Region } from '../../api/multi'
import { Dialog } from '../../components/dialog'
import { Markdown } from '../review/Markdown'
import { ConfirmImage, crop, Preview } from './Canvas'
import { Sheet } from './Sheet'
import { useMulti } from './useMulti'
import './multi.css'

type Draft = { revision: number; attempt: number; regions: Region[] }

/** 无有效编号时不发起任何请求。 */
export default function Multi({ parent }: { parent: number | null }) {
  return parent ? <Workspace parent={parent} /> : <main className="unavailable">
    <h1>多题截图编号无效</h1><a href="#upload">返回上传页</a>
  </main>
}

/** 在只读快照之上保留本页的选题、调整和预览。 */
function Workspace({ parent }: { parent: number }) {
  const { image, page, busy, progress, warning, problem, refresh, send,
    changeVisibility, changing, changeError } = useMulti(parent)
  const [active, setActive] = useState(0)
  const [mistakes, setMistakes] = useState(false)
  const [choices, setChoices] = useState<Record<number, { revision: number; selected: boolean }>>({})
  const [lastRemoved, setLastRemoved] = useState<number>()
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
    return draft?.attempt === row.attempt && draft.revision === row.revision && !row.status ? { ...row, regions: draft.regions } : row
  })
  // 只过滤显示用的下标，原始位置始终对应服务端的同一道题。
  const indices = rows.map((_, i) => i)
  const remaining = indices.filter(i => !rows[i].removed)
  const removed = indices.filter(i => rows[i].removed)
  const undo = lastRemoved !== undefined && rows[lastRemoved]?.removed ? lastRemoved : removed.at(-1)
  const visible = remaining.filter(i => !mistakes || rows[i].hasMistakeMark)
  const canChoose = (i: number) => !rows[i].attempt && !progress[i]?.origin && !progress[i]?.failed && !progress[i]?.uncertain
  const eligible = visible.filter(i => canChoose(i) && rows[i].regions.length)
  const chosen = (i: number) => choices[i]?.revision === rows[i].revision ? choices[i].selected : rows[i].selected
  // 卡片和最终确认按钮共用同一个收费判断，旧失败原因不能授权新尝试。
  const chargeWarning = (i: number) => !!progress[i]?.uncertain || (rows[i].attempt > 0 && !progress[i]?.knownFailure)
  const selected = eligible.filter(chosen)
  const all = eligible.length > 0 && eligible.length === selected.length
  const locked = busy || preparing || changing || !!problem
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
    const next = { ...choices }
    for (const i of indices) next[i] = { revision: rows[i].revision, selected: enabled }
    setChoices(next)
  }

  function adjust(i: number) {
    locate(i)
    setEdit({ revision: rows[i].revision, attempt: rows[i].attempt, regions: rows[i].regions })
    setError('')
    window.scrollTo({ top: 0 })
  }

  /** 按阅读顺序逐份生成最终裁图，用户确认之前不发出请求。 */
  async function prepare(indices: number[]) {
    if (!image || !page || preparingRef.current || locked || edit || !indices.length) return
    preparingRef.current = true
    setPreparing(true)
    setError('')
    const next: Cut[] = []
    try {
      for (const i of indices) {
        if (!alive.current) return
        const row = rows[i]
        next.push(await crop(image, {
          version: page.version, position: i, revision: row.revision, attempt: row.attempt, regions: row.regions,
        }))
      }
      if (alive.current) setCuts(next)
    } catch (reason) {
      setError('第 ' + (indices[next.length] + 1) + ' 题' + (reason instanceof Error ? reason.message : '无法裁切'))
    } finally {
      preparingRef.current = false
      setPreparing(false)
    }
  }

  const outdated = cuts?.some(cut => {
    const row = rows[cut.position]
    return cut.version !== page?.version || !row || row.removed || row.revision !== cut.revision ||
      row.attempt !== cut.attempt || row.status !== 0
  })
  const editing = !!edit && edit.attempt === rows[active]?.attempt && edit.revision === rows[active]?.revision &&
    !rows[active]?.status && !rows[active]?.removed
  useEffect(() => {
    if (edit && !editing) setEdit(undefined)
  }, [edit, editing])

  const fallback = visible[0] ?? -1
  const missing = ready && !visible.includes(active)
  const viewedRemoved = view !== undefined && rows[view]?.removed
  useEffect(() => {
    if (missing && active !== fallback) setActive(fallback)
    if (viewedRemoved) setView(undefined)
    if (outdated) {
      setCuts(undefined)
      setError('分题状态已变化，请重新选择并确认。')
    }
  }, [missing, active, fallback, viewedRemoved, outdated])

  return <main className="multi">
    <div className="between pageHead">
      <div className="inline">
        <a className="back" aria-label="返回上传页" href="#upload"><ArrowLeft size={19} /></a>
        <h1>多题识别</h1>
        <span className="pend">{splitting ? '正在分题' : !ready ? '待分题' :
          busy || rows.some(q => q.status === 1) ? '识别中' : !remaining.length ? '已删空' : count === remaining.length ? '已入库' : '待确认分题'}</span>
      </div>
      <div className="inline summary" aria-live="polite">
        {ready && <span>共 <b>{remaining.length}</b> 题<span className="sep" />已选 <b>{selected.length}</b> 题</span>}
        <button className="tool" title="刷新分题状态" disabled={busy || preparing || changing}
          onClick={() => image ? void refresh() : location.reload()}><RefreshCw size={17} /></button>
      </div>
    </div>
    {(problem || warning || error) && <p role="alert">{problem || warning || error}</p>}
    {changeError && <p role="alert">{changeError}</p>}
    {undo !== undefined && <div className="undo between" role="status">
      <span>已删除第 {undo + 1} 题{removed.length > 1 && `（共删除 ${removed.length} 题）`}</span>
      <div className="inline">
        {removed.length > 1 && <select aria-label="选择要恢复的分题" value={undo}
          onChange={event => setLastRemoved(Number(event.target.value))}>
          {removed.map(i => <option value={i} key={i}>第 {i + 1} 题</option>)}
        </select>}
        <button className="link" disabled={changing || preparing || editing || !!problem}
          onClick={() => void changeVisibility(undo, rows[undo], chosen(undo))}>撤销</button>
      </div>
    </div>}
    {!image && !problem && <p role="status">正在读取多题截图…</p>}
    {image && <div className="workspace">
      <Sheet image={image} parent={parent} rows={rows} selected={selected} current={active}
        editing={editing} locked={locked || !!rows[active]?.status}
        focus={i => locate(i, true)} expand={() => setView(-1)} edit={() => adjust(active)}
        change={regions => setEdit({ revision: rows[active].revision, attempt: rows[active].attempt, regions })}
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
                if (!mistakes) setActive(rows.findIndex(q => !q.removed && q.hasMistakeMark))
                else if (active < 0) setActive(remaining[0] ?? -1)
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
        {ready && !remaining.length && <p className="notice">分题结果已全部删除，可在提示条撤销。上传原图仍保留。</p>}
        {mistakes && remaining.length > 0 && <p className="notice">{visible.length ?
          '只显示有明显批改痕迹的题目。全选和确认仅针对当前筛选结果。' : '当前没有带错题标记的分题，可切回全部题目。'}</p>}
        {visible.map(i => {
          const row = rows[i], job = progress[i]
          // 本地排队、在途或对账不明时，不借共享位置的入库来源开题。
          const origin = job ? job.origin : row.status === 2 ? row.origin_id : null
          const failed = !row.status && (!!row.attempt || !!job?.failed)
          const open = !folded.has(i)
          return <article id={'split-row-' + i} key={i} onClick={e => {
              if (!(e.target as HTMLElement).closest('button,input,a')) locate(i)
            }}
            className={['result', active === i && 'current', row.hasMistakeMark && 'mistake',
              !selected.includes(i) && !row.attempt && 'unselected'].filter(Boolean).join(' ')}>
            <div className="between rtop">
              <div className="inline">
                {canChoose(i) && <input type="checkbox" aria-label={`选择第 ${i + 1} 题`}
                  checked={selected.includes(i)} disabled={locked || editing || !row.regions.length}
                  onChange={e => choose([i], e.target.checked)} />}
                <button disabled={editing} onClick={() => locate(i)}><strong>第 {i + 1} 题</strong></button>
                {row.label && <span className="info">原题号 {row.label}</span>}
                <Badges row={row} />
              </div>
              <div className="card-actions">
                <button className="tool" aria-expanded={open} aria-label={`展开或收起第 ${i + 1} 题`}
                  onClick={e => {
                    e.stopPropagation()
                    const next = new Set(folded)
                    if (open) next.add(i)
                    else next.delete(i)
                    setFolded(next)
                  }}>{open ? <ChevronUp size={17} /> : <ChevronDown size={17} />}</button>
                {!row.status && (!job || job.queued || (job.failed && !busy)) && (
                  <button className="remove-item" title="删除该分题" aria-label="删除该分题"
                    disabled={changing || preparing || editing || !!problem}
                    onClick={event => {
                      event.stopPropagation()
                      if (event.detail > 1) return
                      setLastRemoved(i)
                      void changeVisibility(i, row, chosen(i))
                    }}>
                    <CircleX size={22} strokeWidth={1.65} />
                  </button>
                )}
              </div>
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
              <span>{job?.label || (origin ? '已入库' : failed ? '本机未入库，上游可能已计费' : '识别中…')}</span>
              {origin ? <a href={'#review?origin_id=' + origin}>查看题目</a>
                : failed && <button className="link" disabled={locked || editing || !row.regions.length}
                  onClick={() => void prepare([i])}>{chargeWarning(i) ? chargedRetry : '重试本题'}</button>}
            </div>}
          </article>
        })}
      </div>
    </div>}
    {ready && <div className="bottom between">
      <div className="inline chips">
        {selected.length ? <>已选题目 {selected.map(i => <button className="chip" disabled={editing}
          key={i} onClick={() => locate(i, true)}>{i + 1}</button>)}</> : count ? '已入库 ' + count + ' 题' : !remaining.length ? '暂无分题' : '请至少选择一道题'}
      </div>
      <div className="inline">
        <a className="secondary" href="#upload">返回上传页</a>
        <button className="primary" disabled={!selected.length || editing || locked}
          onClick={() => void prepare(selected)}><Check size={17} />
          {preparing ? '裁切中…' : busy ? '提交中…' : `确认分题（${selected.length}）`}</button>
      </div>
    </div>}
    {view !== undefined && !rows[view]?.removed && image && <Dialog title={view < 0 ? '多题截图 · 原图' : `第 ${view + 1} 题`} onClose={() => setView(undefined)}>
      <div className="preview"><Preview image={image} regions={view < 0 ? undefined : rows[view].regions} /></div>
    </Dialog>}
    {cuts && !outdated && <Dialog title={`分题预览 · ${cuts.length} 题`} onClose={() => setCuts(undefined)}>
      <div className="preview">{cuts.map(cut => <div key={cut.position}>
        <strong>第 {cut.position + 1} 题</strong><ConfirmImage cut={cut} />
      </div>)}</div>
      <p>{outdated ? '题目进度已变化，请关闭后重新选择。' :
        '确认后只发送以上选中的裁切图至方舟识别；如需配图，可能再次外发并计费。请核对题框和个人信息。'}</p>
      <div className="between">
        <button className="link" onClick={() => setCuts(undefined)}>继续调整</button>
        <button className="primary" disabled={locked || outdated} onClick={() => {
          setCuts(undefined)
          void send(cuts)
        }}>{cuts.some(cut => chargeWarning(cut.position))
          ? chargedRetry : '确认识别并保存'}</button>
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
