import { useCallback, useEffect, useRef, useState } from 'react'
import { RecognitionRejected } from '../../api/request'
import { confirm, getImage, getPage, identify, setVisibility, type Cut, type Item, type Page, type Target } from '../../api/multi'

type Attempt = Pick<Target, 'version' | 'position' | 'attempt' | 'revision'>
type Progress = { label: string; origin?: number; failed?: boolean; queued?: boolean; uncertain?: Attempt }

/** attempt 在认领时递增。不能用另一版本、位置、修订或另一次提交的结果结算本次。 */
function reconcile(target: Attempt, page?: Page): Progress {
  const row = page?.questions[target.position]
  if (page?.phase === 'ready' && page.version === target.version && row && !row.removed &&
      row.revision === target.revision && row.attempt === target.attempt + 1 &&
      row.origin_id !== null && Number.isSafeInteger(row.origin_id) && row.origin_id > 0) {
    if (row.status === 2) return { label: '已入库', origin: row.origin_id }
    if (row.status === 1) return { label: '本次仍在识别，正在核对', uncertain: target }
    if (row.status === 0) return { label: '本次在本机未入库，上游可能已计费', failed: true, uncertain: target }
  }
  return { label: '无法确认本次提交，结果未知', failed: true, uncertain: target }
}

/** 模型请求只从按钮事件发出，后台或重新进入页面只查询进度。 */
export function useMulti(parent: number) {
  const [image, setImage] = useState<ImageBitmap>()
  const [page, setPage] = useState<Page>()
  const [problem, setProblem] = useState('')
  const [warning, setWarning] = useState('')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<Record<number, Progress>>({})
  const [changing, setChanging] = useState(false)
  const [changeError, setChangeError] = useState('')
  const mutation = useRef<AbortController | null>(null)
  const dispatched = useRef(new Set<number>())
  const queue = useRef(new Map<number, Cut>())
  const read = useRef<AbortController | null>(null)
  const write = useRef<AbortController | null>(null)

  /** 取消前一份快照，提交中不接纳旧状态。 */
  const refresh = useCallback(async () => {
    if (write.current || mutation.current) return
    read.current?.abort()
    const ctrl = new AbortController()
    read.current = ctrl
    try {
      const next = await getPage(parent, ctrl.signal)
      if (ctrl.signal.aborted) return
      setPage(next)
      setProblem('')
      setProgress(old => {
        const latest: Record<number, Progress> = {}
        for (const [index, job] of Object.entries(old)) {
          if (job.uncertain) latest[+index] = reconcile(job.uncertain, next)
          else if (job.failed && next.questions[+index]?.status === 0) latest[+index] = job
        }
        return latest
      })
      if (next.phase === 'ready' || next.phase === 'processing') setWarning('')
    } catch (error) {
      if (!ctrl.signal.aborted) {
        setProblem(message(error))
        setProgress(old => Object.fromEntries(Object.entries(old).map(([position, job]) =>
          [position, job.uncertain ? reconcile(job.uncertain) : job])))
      }
    } finally {
      if (read.current === ctrl) read.current = null
    }
  }, [parent])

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
      read.current?.abort()
      write.current?.abort()
      mutation.current?.abort()
      source?.close()
    }
  }, [parent, refresh])

  useEffect(() => {
    if (busy || !page || !(page.phase === 'processing' || page.questions.some(q => q.status === 1))) return
    const timer = window.setInterval(() => {
      if (!document.hidden && !read.current) void refresh()
    }, 3500)
    return () => clearInterval(timer)
  }, [busy, page, refresh])

  /** 未发送的题先退出本地队列。仅在服务端确认后更新该题，保留其他题的进度。 */
  async function changeVisibility(position: number, row: Item, selected: boolean) {
    if (!page || mutation.current || row.status || problem || dispatched.current.has(position)) return
    const ctrl = new AbortController()
    mutation.current = ctrl
    read.current?.abort()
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
        if (!write.current) await refresh()
      }
    }
  }

  /** 同步锁拦截双击，结束后始终用只读查询核对，回执丢失不重发。 */
  async function send(cuts?: Cut[]) {
    if (!page || write.current || mutation.current || problem) return
    const ctrl = new AbortController()
    write.current = ctrl
    read.current?.abort()
    setBusy(true)
    setWarning('')
    try {
      if (cuts) await submit(cuts, ctrl.signal)
      else await identify(parent, page.version, ctrl.signal)
    } catch (error) {
      if (!ctrl.signal.aborted) setWarning(message(error))
    } finally {
      if (!ctrl.signal.aborted) {
        write.current = null
        await refresh()
        dispatched.current.clear()
        setBusy(false)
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
        const mark = (value: Progress) => setProgress(old => ({ ...old, [cut.position]: value }))
        mark({ label: '识别中…' })
        try {
          const origin = await confirm(parent, cut, signal)
          if (!signal.aborted) mark({ label: '已入库', origin })
        } catch (error) {
          if (signal.aborted) return
          if (error instanceof RecognitionRejected) mark({ label: error.message, failed: true })
          else {
            const { version, position, attempt, revision } = cut
            const target = { version, position, attempt, revision }
            mark({ label: '回执不明，正在核对', uncertain: target })
            const latest = await getPage(parent, signal).catch(() => undefined)
            if (!signal.aborted) mark(reconcile(target, latest))
          }
        }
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
