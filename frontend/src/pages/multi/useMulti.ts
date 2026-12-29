import { useCallback, useEffect, useRef, useState } from 'react'
import { RecognitionRejected } from '../../api/request'
import { confirm, getImage, getPage, identify, setVisibility, type Cut, type Item, type Page, type Region, type Target } from '../../api/multi'

type Attempt = Readonly<Omit<Target, 'regions'> & { parent: number; regions: readonly Readonly<Region>[] }>
type Receipt = { target: Attempt; rejection?: RecognitionRejected; successOrigin?: number }
type Progress = { label: string; origin?: number; queued?: boolean; failed?: boolean; uncertain?: boolean; knownFailure?: boolean }

type Local = Progress & { receipt?: Receipt }

/** 只保存提交所用的编号和有序框值，不保留 Blob 或可编辑的数组引用。 */
function snapshot(parent: number, cut: Cut): Attempt {
  const { version, position, revision, attempt, regions } = cut
  return { parent, version, position, revision, attempt, regions: regions.map(r => ({ ...r })) }
}

/** 副作用已认领时 attempt+1；位置、可见性修订和有序裁框也必须同时匹配。 */
function matchedRow(page: Page | undefined, t: Attempt, claimed: boolean) {
  const row = page?.questions[t.position]
  if (page?.phase === 'ready' && page.parent === t.parent && page.version === t.version && row && !row.removed &&
      row.revision === t.revision && row.attempt === t.attempt + Number(claimed) &&
      row.regions.length === t.regions.length && t.regions.every((r, i) => {
        const other = row.regions[i]
        return r.x === other.x && r.y === other.y && r.w === other.w && r.h === other.h
      })) return row
}

/** 直接成功以本次回执为据；不明回执只能从完全匹配的共享记录取得来源。 */
function reconcile(page: Page | undefined, job: Local): Progress {
  if (!job.receipt || job.receipt.successOrigin) return job
  const { target: t, rejection } = job.receipt
  const claimed = rejection?.claimed !== false
  const row = matchedRow(page, t, claimed)
  if (row?.status === 0 && rejection && claimed) {
    return { label: rejection.message, failed: true, knownFailure: true }
  }
  if (row && !rejection) {
    if (row.status === 2) return { label: '已核对到匹配的入库记录（不能据此判断计费归属）', origin: row.origin_id! }
    if (row.status === 1) return { label: '匹配的记录仍在识别，正在核对', uncertain: true }
    if (row.status === 0) return { label: '匹配的记录在本机未入库，上游可能已计费', failed: true, uncertain: true }
  }
  const status = page?.questions[t.position]?.status
  const shared = status === 2 ? '共享位置已入库' : status === 1 ? '共享位置正在识别' : '共享位置未确认入库'
  if (rejection && !claimed) return {
    label: '本次预览未认领' + (row ? '：' + rejection.message : '') + '；' + shared, failed: true, uncertain: true,
  }
  return { label: shared + (rejection ? '；旧回执不适用于当前尝试' : '；无法确认本次提交，结果未知'),
    failed: true, uncertain: true }
}

/** 历史成功不变；较新的共享读只允许打开同一认领、同一来源且目前仍入库的题。 */
function currentEntry(page: Page, receipt: Receipt): Local {
  const row = matchedRow(page, receipt.target, true)
  const same = !!row && row.origin_id === receipt.successOrigin
  const status = page.questions[receipt.target.position]?.status
  const shared = status === undefined ? '未查到共享位置' : ['共享位置当前未入库', '共享位置正在识别', '共享位置已入库'][status]
  return { receipt, label: '本次曾收到入库回执；' + shared + (same ? '' : '，与本次记录不匹配'),
    origin: same && status === 2 ? receipt.successOrigin : undefined, failed: status === 0,
    uncertain: !same && status === 0 }
}

/** 模型请求只从按钮事件发出，后台或重新进入页面只查询进度。 */
export function useMulti(parent: number) {
  const [image, setImage] = useState<ImageBitmap>()
  const [page, setPage] = useState<Page>()
  const [problem, setProblem] = useState('')
  const [warning, setWarning] = useState('')
  const [busy, setBusy] = useState(false)
  const [local, setLocal] = useState<Record<number, Local>>({})
  const jobs = useRef(local)
  /** 同步发布不可变的 job 对象，使同一事件内随即发起的 GET 也能捕获其身份。 */
  const setProgress = useCallback((change: (previous: Record<number, Local>) => Record<number, Local>) => {
    jobs.current = change(jobs.current)
    setLocal(jobs.current)
  }, [])
  const progress: Record<number, Progress> = Object.fromEntries(Object.entries(local).map(([position, job]) =>
    [position, reconcile(problem ? undefined : page, job)]))
  const [changing, setChanging] = useState(false)
  const [changeError, setChangeError] = useState('')
  const mutation = useRef<AbortController | null>(null)
  const dispatched = useRef(new Set<number>())
  const queue = useRef(new Map<number, Cut>())
  const read = useRef<{ ctrl: AbortController; task: Promise<void>; again: boolean } | null>(null)
  const write = useRef<AbortController | null>(null)

  /** 同一父图共用单飞读取；若新回执落在读途中，读完再取一份，不碰本地提交队列。 */
  const refresh = useCallback((changed = false): Promise<void> => {
    if (mutation.current) return Promise.resolve()
    if (read.current && !read.current.ctrl.signal.aborted) {
      if (changed) read.current.again = true
      return read.current.task
    }
    const flight = { ctrl: new AbortController(), task: Promise.resolve(), again: false }
    const { signal } = flight.ctrl
    read.current = flight
    flight.task = (async () => {
      do {
        flight.again = false
        const atStart = jobs.current
        try {
          const next = await getPage(parent, signal)
          if (signal.aborted) break
          setPage(next)
          setProblem('')
          // 迟到回执和重试都会替换 job。只更新这次 GET 发起前就已成功的同一个对象。
          setProgress(now => Object.fromEntries(Object.entries(now).map(([pos, job]) => [pos,
            job === atStart[Number(pos)] && job.receipt?.successOrigin ? currentEntry(next, job.receipt) : job,
          ])))
          if (next.phase === 'ready' || next.phase === 'processing') setWarning('')
        } catch (error) {
          if (!signal.aborted) setProblem(message(error))
        }
      } while (!signal.aborted && flight.again)
      if (read.current === flight) read.current = null
    })()
    return flight.task
  }, [parent, setProgress])

  useEffect(() => {
    const ctrl = new AbortController()
    let source: ImageBitmap | undefined
    getImage(parent, ctrl.signal).then(bitmap => {
      if (ctrl.signal.aborted) bitmap.close()
      else {
        source = bitmap
        setImage(bitmap)
        void refresh()
      }
    }).catch(error => { if (!ctrl.signal.aborted) setProblem(message(error)) })
    return () => {
      ctrl.abort()
      read.current?.ctrl.abort()
      write.current?.abort()
      mutation.current?.abort()
      source?.close()
    }
  }, [parent, refresh])

  const watching = page?.phase === 'processing' || page?.questions.some(q => q.status === 1) ||
    (busy && Object.values(local).some(job => job.receipt && !job.receipt.successOrigin && !job.receipt.rejection))
  useEffect(() => {
    if (!watching) return
    const timer = window.setInterval(() => {
      if (!document.hidden && !read.current) void refresh()
    }, 3500)
    return () => clearInterval(timer)
  }, [watching, refresh])

  /** 未发送的题先退出本地队列。仅在服务端确认后更新该题，保留其他题的进度。 */
  async function changeVisibility(position: number, row: Item, selected: boolean) {
    if (!page || mutation.current || row.status || problem || dispatched.current.has(position)) return
    const ctrl = new AbortController()
    mutation.current = ctrl
    read.current?.ctrl.abort()
    setChanging(true)
    setChangeError('')
    const dequeued = queue.current.delete(position)
    if (dequeued) setProgress(old => {
      const next = { ...old }
      delete next[position]
      return next
    })
    try {
      const state = await setVisibility(parent, {
        version: page.version, position, revision: row.revision, attempt: row.attempt,
        removed: !row.removed, selected, regions: row.regions,
      }, ctrl.signal)
      if (ctrl.signal.aborted) return
      setPage(old => old && ({
        ...old, questions: old.questions.map((q, i) => i === position ? { ...q, ...state } : q),
      }))
    } catch (error) {
      if (!ctrl.signal.aborted) setChangeError(message(error) +
        (dequeued ? '。本题已退出待发队列，请核对后手动提交。' : ''))
    } finally {
      mutation.current = null
      if (!ctrl.signal.aborted) {
        setChanging(false)
        await refresh()
      }
    }
  }

  /** 同步锁拦截双击，结束后始终用只读查询核对，回执丢失不重发。 */
  async function send(cuts?: Cut[]) {
    if (!page || write.current || mutation.current || problem) return
    const ctrl = new AbortController()
    write.current = ctrl
    read.current?.ctrl.abort()
    setBusy(true)
    setWarning('')
    try {
      if (cuts) await submit(cuts, ctrl.signal)
      else await identify(parent, page.version, ctrl.signal)
    } catch (error) {
      if (!ctrl.signal.aborted) setWarning(message(error))
    } finally {
      if (!ctrl.signal.aborted) {
        if (cuts) await read.current?.task
        else await refresh(true)
        if (!ctrl.signal.aborted) {
          write.current = null
          dispatched.current.clear()
          setBusy(false)
        }
      }
    }
  }

  /** 最多两题并行，离页不再发送排队中的题，单题失败不重放整批。 */
  async function submit(cuts: Cut[], signal: AbortSignal) {
    setProgress(old => ({ ...old, ...Object.fromEntries(cuts.map(cut => [cut.position, { label: '排队中', queued: true }])) }))
    queue.current = new Map(cuts.map(cut => [cut.position, cut]))
    /** 每份裁图只发一次；回执不明立即只读核对，不等待其他排队项。 */
    async function consume() {
      while (!signal.aborted && queue.current.size) {
        const cut = queue.current.values().next().value!
        queue.current.delete(cut.position)
        dispatched.current.add(cut.position)
        const target = snapshot(parent, cut)
        const mark = (value: Local) => setProgress(old => ({ ...old, [cut.position]: value }))
        mark({ label: '识别中…' })
        try {
          const origin = await confirm(parent, cut, signal)
          if (!signal.aborted) mark({ label: '本次已收到入库回执，尚未核对当前共享状态', origin, receipt: { target, successOrigin: origin } })
        } catch (error) {
          if (signal.aborted) return
          mark({ label: '正在核对', receipt: { target, rejection: error instanceof RecognitionRejected ? error : undefined } })
        }
        if (!signal.aborted) void refresh(true)
      }
    }
    await Promise.all([consume(), consume()])
  }

  return { image, page, problem, warning, progress, busy, refresh, send, changeVisibility, changing, changeError }
}

/** 网络异常只引导核对，不推定后端未收到请求。 */
function message(error: unknown) {
  return error instanceof Error && error.name === 'Error' ? error.message : '回执不明，请刷新核对'
}
