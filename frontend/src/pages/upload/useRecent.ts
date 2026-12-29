import { useCallback, useEffect, useRef, useState } from 'react'
import { RecognitionRejected } from '../../api/request'
import { subscribeUpdates } from '../../api/notebookEvents'
import {
  deleteOriginal,
  identifyOriginal,
  queryOriginals,
  queryStatuses,
  type Original,
} from '../../api/upload'

type Job = { controller: AbortController; phase: 'posting' | 'verify' | 'deleting' }
type Outcome = { message: string; uncertain?: boolean }
type State = 'loading' | 'ready' | 'empty' | 'error'

/** 按编号管理操作，清单和状态分别只采纳最新的查询。 */
export function useRecent() {
  const [recent, setRecent] = useState<Original[]>([])
  const [state, setState] = useState<State>('loading')
  const [problem, setProblem] = useState('')
  const [outcomes, setOutcomes] = useState<Record<number, Outcome>>({})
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

  /** 记录到具体卡号，刷新清单或其他卡成功不会覆盖不明结果。 */
  const outcome = useCallback((id: number, value?: Outcome) => {
    setOutcomes(old => {
      const next = { ...old }
      if (value) next[id] = value
      else delete next[id]
      return next
    })
  }, [])

  /** 在首屏、手动刷新和写入成功时读取完整原图。 */
  const refresh = useCallback(
    async (saved = false) => {
      reading.current?.abort()
      checking.current?.abort()
      const ctrl = new AbortController()
      reading.current = ctrl
      setState('loading')
      setProblem('')
      try {
        const rows = await queryOriginals(ctrl.signal)
        if (ctrl.signal.aborted) return false
        setRecent(rows)
        setSyncError(false)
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
    [],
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
    const verifying = [...active].filter(([, job]) => job.phase === 'verify')
    if (state === 'loading' || (!watched.length && !verifying.length)) return
    let timer: number
    /** 可见且有在途操作时才同步，编号或顺序变化才重拉原图。 */
    async function sync() {
      if (document.hidden || reading.current || jobs.current !== active) return
      const ctrl = new AbortController()
      checking.current = ctrl
      try {
        const items = await queryStatuses(ctrl.signal)
        if (ctrl.signal.aborted) return
        setSyncError(false)
        for (const [id, job] of verifying) {
          const status = items.find(row => row.question_id === id)?.status
          if (status === 1) continue
          if (status === undefined) outcome(id, { message: '已离开最近六张，结果未知', uncertain: true })
          else if (status === 2) outcome(id)
          else outcome(id, { message: '本机未完成识别，上游可能已计费', uncertain: true })
          if (jobs.current.get(id) === job) update(id)
        }
        // 其他窗口或先前对账失败的在途卡也可能迟到完成。
        for (const row of recent) {
          if (row.status !== 1 || active.has(row.question_id)) continue
          const status = items.find(item => item.question_id === row.question_id)?.status
          if (status === 0) outcome(row.question_id, { message: '本机未完成识别，上游可能已计费', uncertain: true })
          if (status === 2) outcome(row.question_id)
        }
        if (items.length !== recent.length || items.some((item, i) => item.question_id !== recent[i].question_id)) {
          void refresh()
          return
        }
        setRecent(recent.map((row, i) => ({ ...row, status: items[i].status, type: items[i].type })))
      } catch {
        if (!ctrl.signal.aborted) {
          setSyncError(true)
          for (const [id, job] of verifying) {
            outcome(id, { message: '状态查询失败，识别结果未知', uncertain: true })
            if (jobs.current.get(id) === job) update(id)
          }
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
    const immediate = verifying.some(([id]) => recent.find(row => row.question_id === id)?.status !== 1)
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
  }, [active, state, recent, outcome, refresh, update])

  /** 识别回执不直接改卡，始终以服务端当前状态为准。 */
  async function identify(id: number) {
    if (jobs.current.has(id)) return
    const controller = new AbortController()
    update(id, { controller, phase: 'posting' })
    setProblem('')
    outcome(id)
    try {
      await identifyOriginal(id, controller.signal)
    } catch (reason) {
      if (controller.signal.aborted) return
      if (reason instanceof RecognitionRejected) {
        outcome(id, { message: reason.message })
        update(id)
        void refresh()
        return
      }
      outcome(id, { message: '未收到明确识别回执，正在核对' })
    }
    if (!controller.signal.aborted) update(id, { controller, phase: 'verify' })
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
      outcome(id)
      setRecent((rows) => rows.filter((row) => row.question_id !== id))
      await refresh()
    } catch {
      if (controller.signal.aborted) return
      update(id, prior ? { controller, phase: 'verify' } : undefined)
      setProblem(`#${id} 删除失败，请刷新核对后重试。`)
    }
  }

  return { recent, state, problem, syncError, outcomes, active, refresh, identify, discard }
}
