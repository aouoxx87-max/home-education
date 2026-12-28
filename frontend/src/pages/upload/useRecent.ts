import { useCallback, useEffect, useRef, useState } from 'react'
import { subscribeUpdates } from '../../api/notebookEvents'
import {
  deleteOriginal,
  identifyOriginal,
  queryOriginals,
  queryStatuses,
  type Original,
} from '../../api/upload'

type Job = { controller: AbortController; phase: 'posting' | 'verify' | 'deleting' }
type State = 'loading' | 'ready' | 'empty' | 'error'

/** 按编号管理操作，清单和状态分别只采纳最新的查询。 */
export function useRecent() {
  const [recent, setRecent] = useState<Original[]>([])
  const [state, setState] = useState<State>('loading')
  const [problem, setProblem] = useState('')
  const [syncError, setSyncError] = useState(false)
  const reading = useRef<AbortController | null>(null)
  const checking = useRef<AbortController | null>(null)
  const jobs = useRef(new Map<number, Job>())
  const [active, setActive] = useState(jobs.current)

  /** 同步占位以拦住同一帧的连续点击，旧状态请求不能解锁新操作。 */
  const update = useCallback((id: number, job?: Job) => {
    checking.current?.abort()
    const next = new Map(jobs.current)
    if (job) next.set(id, job)
    else next.delete(id)
    jobs.current = next
    setActive(next)
  }, [])

  /** 只用操作结束之后发出的查询解除核对锁。 */
  const accept = useCallback(
    (rows: Original[], snapshot: Map<number, Job>) => {
      setRecent(rows)
      setSyncError(false)
      for (const [id, job] of snapshot) {
        if (job !== jobs.current.get(id) || job.phase !== 'verify') continue
        if (rows.find((row) => row.question_id === id)?.status === 0)
          setProblem(`#${id} 识别未完成，请重试。`)
        update(id)
      }
    },
    [update],
  )

  /** 在首屏、手动刷新和写入成功时读取完整原图。 */
  const refresh = useCallback(
    async (saved = false) => {
      reading.current?.abort()
      checking.current?.abort()
      const ctrl = new AbortController()
      reading.current = ctrl
      const snapshot = jobs.current
      setState('loading')
      setProblem('')
      try {
        const rows = await queryOriginals(ctrl.signal)
        if (ctrl.signal.aborted) return false
        accept(rows, snapshot)
        setState(rows.length ? 'ready' : 'empty')
        return true
      } catch {
        if (ctrl.signal.aborted) return false
        setProblem(saved ? '已保存，最近上传加载失败' : '最近上传加载失败')
        setState('error')
        return false
      } finally {
        if (reading.current === ctrl) reading.current = null
      }
    },
    [accept],
  )

  useEffect(() => {
    void refresh()
    const unsubscribe = subscribeUpdates(update => {
      if (update.type === 'delete') void refresh()
    })
    return () => {
      unsubscribe()
      reading.current?.abort()
      checking.current?.abort()
      for (const job of jobs.current.values()) job.controller.abort()
    }
  }, [refresh])

  useEffect(() => {
    const watched = recent.filter((row) => {
      const phase = active.get(row.question_id)?.phase
      return phase !== 'deleting' && (row.status === 1 || phase === 'posting' || phase === 'verify')
    })
    if (state === 'loading' || !watched.length) return
    let timer: number
    /** 可见且有在途操作时才同步，编号或顺序变化才重拉原图。 */
    async function sync() {
      if (document.hidden || reading.current || jobs.current !== active) return
      const ctrl = new AbortController()
      checking.current = ctrl
      try {
        const items = await queryStatuses(ctrl.signal)
        if (ctrl.signal.aborted) return
        if (
          items.length !== recent.length ||
          items.some((item, i) => item.question_id !== recent[i].question_id)
        ) {
          void refresh()
          return
        }
        const failed = items.filter(
          (item, i) => recent[i].status === 1 && item.status === 0 && !active.has(item.question_id),
        )
        if (failed.length)
          setProblem(failed.map((item) => '#' + item.question_id).join('、') + ' 识别未完成，请重试。')
        accept(
          recent.map((row, i) => ({ ...row, status: items[i].status, type: items[i].type })),
          active,
        )
      } catch {
        if (!ctrl.signal.aborted) {
          setSyncError(true)
          timer = window.setTimeout(sync, 4000)
        }
      }
    }
    /** 隐藏时取消查询，回到页面立即核对。 */
    function visibility() {
      clearTimeout(timer)
      checking.current?.abort()
      if (!document.hidden) void sync()
    }
    const immediate = watched.some((row) => active.get(row.question_id)?.phase === 'verify')
    const starting = watched.some(
      (row) => row.status === 0 && active.get(row.question_id)?.phase === 'posting',
    )
    timer = window.setTimeout(sync, immediate ? 0 : starting ? 350 : 1800)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      clearTimeout(timer)
      checking.current?.abort()
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [active, state, recent, accept, refresh])

  /** 识别回执不直接改卡，始终以服务端当前状态为准。 */
  async function identify(id: number) {
    if (jobs.current.has(id)) return
    const controller = new AbortController()
    update(id, { controller, phase: 'posting' })
    setProblem('')
    try {
      await identifyOriginal(id, controller.signal)
    } catch {
      if (!controller.signal.aborted) setSyncError(true)
    } finally {
      if (!controller.signal.aborted) update(id, { controller, phase: 'verify' })
    }
  }

  /** 删除优先，终止旧回执处理；失败时保留题卡并核对在途识别。 */
  async function discard(id: number) {
    const prior = jobs.current.get(id)
    if (prior?.phase === 'deleting') return
    prior?.controller.abort()
    const controller = new AbortController()
    update(id, { controller, phase: 'deleting' })
    setProblem('')
    try {
      await deleteOriginal(id, controller.signal)
      if (controller.signal.aborted) return
      update(id)
      setRecent((rows) => rows.filter((row) => row.question_id !== id))
      await refresh()
    } catch {
      if (controller.signal.aborted) return
      update(id, prior ? { controller, phase: 'verify' } : undefined)
      setProblem(`#${id} 删除失败，请刷新核对后重试。`)
    }
  }

  return { recent, state, problem, syncError, active, refresh, identify, discard }
}
