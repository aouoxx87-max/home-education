import { useCallback, useEffect, useRef, useState } from 'react'
import { RecognitionRejected } from '../../api/request'
import { subscribeUpdates } from '../../api/notebookEvents'
import {
  deleteOriginal,
  identifyOriginal,
  queryOriginals,
  queryStatuses,
  type CardStatus,
  type Original,
} from '../../api/upload'

type Job = { controller: AbortController; phase: 'posting' | 'verify' | 'settled' | 'deleting' }
type Outcome = { message: string; uncertain?: boolean; completed?: boolean }
type State = 'loading' | 'ready' | 'empty' | 'error'

const markerKey = 'xiaoxiao:unsettled-originals'

/** 本标签页只保存可能已发出的卡号，不保存图片、正文或费用判断。 */
function restoreMarkers(): Set<number> | null {
  try {
    const ids = JSON.parse(sessionStorage.getItem(markerKey) ?? '[]')
    if (Array.isArray(ids) && ids.every(id => Number.isSafeInteger(id) && id > 0)) return new Set(ids)
  } catch { /* 不可读取时不能把旧标记视为空。 */ }
  return null
}

/** 按编号管理操作，清单和状态分别只采纳最新的查询。 */
export function useRecent() {
  const [recent, setRecent] = useState<Original[]>([])
  const [state, setState] = useState<State>('loading')
  const [problem, setProblem] = useState('')
  const [outcomes, setOutcomes] = useState<Record<number, Outcome>>({})
  const [syncError, setSyncError] = useState(false)
  const reading = useRef<AbortController | null>(null)
  const checking = useRef<AbortController | null>(null)
  const [marked, setMarked] = useState(restoreMarkers)
  const markers = useRef(marked)
  const [active, setActive] = useState(() => new Map<number, Job>(Array.from(marked ?? [],
    id => [id, { controller: new AbortController(), phase: 'verify' }])))
  const jobs = useRef(active)
  // 与本标签页的 POST 回执分开：只记录确实看到的共享识别及其未完成风险，不持久化。
  const [sharedRounds, setSharedRounds] = useState<ReadonlyMap<number, 'identifying' | 'retry'>>(() => new Map())
  const rounds = useRef(sharedRounds)

  /** 两种 GET 采用同一转移规则。旧请求不能跨越本地任务的开始/结算记录一个新的 1。 */
  const observe = useCallback((rows: CardStatus[], atStart: Map<number, Job>) => {
    const next = new Map(rounds.current)
    // 清单只覆盖最近六张；缺席或换位不是状态变化，只处理实际读到的编号。
    for (const { question_id: id, status } of rows) {
      const local = jobs.current.get(id)
      if (atStart.get(id) !== local) continue
      if (status === 2) next.delete(id)
      else if ((!local || local.phase === 'settled') && !markers.current?.has(id)) {
        if (status === 1 && !next.has(id)) next.set(id, 'identifying')
        else if (status === 0 && next.get(id) === 'identifying') next.set(id, 'retry')
      }
    }
    rounds.current = next
    setSharedRounds(next)
  }, [])

  /** 同步落标再发 POST；无法保存时不冒险外发。只有可核实的结算才消标。 */
  const mark = useCallback((id: number, pending: boolean) => {
    if (!markers.current) return false
    const next = new Set(markers.current)
    if (pending) next.add(id)
    else next.delete(id)
    try {
      if (next.size) sessionStorage.setItem(markerKey, JSON.stringify([...next]))
      else sessionStorage.removeItem(markerKey)
    } catch {
      if (pending) return false
      // 已知成功在本页仍须结算；无法删除的存储标记仅在下次重载时保守对账。
    }
    markers.current = next
    setMarked(next)
    return true
  }, [])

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
      const atStart = jobs.current
      try {
        const rows = await queryOriginals(ctrl.signal)
        if (ctrl.signal.aborted) return false
        observe(rows, atStart)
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
    [observe],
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
    const verifying = new Set([...active].filter(([, job]) => job.phase === 'verify' || job.phase === 'settled').map(([id]) => id))
    const pending = new Set([...verifying, ...[...(marked ?? [])].filter(id => !active.has(id))])
    if (state === 'loading' || (!watched.length && !pending.size)) return
    let timer: number
    /** 可见且有在途操作时才同步，编号或顺序变化才重拉原图。 */
    async function sync() {
      if (document.hidden || reading.current || jobs.current !== active) return
      const ctrl = new AbortController()
      checking.current = ctrl
      try {
        const items = await queryStatuses(ctrl.signal)
        if (ctrl.signal.aborted) return
        observe(items, active)
        setSyncError(false)
        const listChanged = items.length !== recent.length || items.some((item, i) => item.question_id !== recent[i].question_id)
        for (const id of pending) {
          const status = items.find(row => row.question_id === id)?.status
          if (active.get(id)?.phase === 'settled') {
            // 直接成功已结算费用标记。0/缺卡/1 只是此刻共享状态，不解释为本次失败。
            if (!listChanged) update(id)
            continue
          }
          if (status === 1) {
            outcome(id, { message: '仍在识别，正在核对' })
            continue
          }
          if (status === undefined) outcome(id, { message: '已离开最近六张，结果未知', uncertain: true })
          else if (status === 2) {
            if (markers.current?.has(id)) mark(id, false)
            outcome(id)
          } else outcome(id, { message: '本机未完成识别，上游可能已计费', uncertain: true })
          if (verifying.has(id)) update(id)
        }
        if (listChanged) {
          // 完整清单若已加载失败，只低频核对编号，不循环重拉大图。
          if (state === 'error') timer = window.setTimeout(sync, 4000)
          else void refresh()
          return
        }
        setRecent(recent.map((row, i) => ({ ...row, status: items[i].status, type: items[i].type })))
      } catch {
        if (!ctrl.signal.aborted) {
          setSyncError(true)
          for (const id of pending) {
            if (active.get(id)?.phase === 'settled') continue // 仅重试 GET，保留成功回执。
            outcome(id, { message: '状态查询失败，识别结果未知', uncertain: true })
            if (verifying.has(id)) update(id)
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
    const immediate = state !== 'error' && [...verifying].some(id =>
      active.get(id)?.phase === 'settled' || recent.find(row => row.question_id === id)?.status !== 1)
    const starting = watched.some(
      (row) => row.status === 0 && active.get(row.question_id)?.phase === 'posting',
    )
    timer = window.setTimeout(sync, immediate ? 0 : starting ? 350 : watched.length ? 1800 : 4000)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      clearTimeout(timer)
      checking.current?.abort()
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [active, marked, state, recent, observe, outcome, refresh, update, mark])

  /** 已校验的同卡状态 2 可结算；状态 1 或回执不明继续只读对账。 */
  async function identify(id: number, acceptsCharge: boolean) {
    const prior = !!markers.current?.has(id)
    if (jobs.current.has(id) || ((prior || rounds.current.get(id) === 'retry') && !acceptsCharge)) return
    if (!mark(id, true)) {
      setProblem('无法保存本标签页的识别标记，本次未发送。请检查浏览器会话存储。')
      return
    }
    const controller = new AbortController()
    update(id, { controller, phase: 'posting' })
    setProblem('')
    outcome(id, { message: '本次识别请求中…' })
    try {
      const status = await identifyOriginal(id, controller.signal)
      if (controller.signal.aborted) return
      if (status === 2) {
        mark(id, false)
        outcome(id, { message: '本次识别已入库', completed: true })
        // POST 回执不写共享清单。若完整 GET 尚在读，等它结束再用轻量 GET 核对。
        update(id, { controller, phase: 'settled' })
        return
      }
      outcome(id, { message: '本次识别中，正在核对' })
    } catch (reason) {
      if (controller.signal.aborted) return
      if (reason instanceof RecognitionRejected) {
        if (!prior) mark(id, false)
        outcome(id, { message: reason.message + (prior ? '；较早提交尚未核清' : ''), uncertain: prior })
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
      if (rounds.current.has(id)) {
        const next = new Map(rounds.current)
        next.delete(id)
        rounds.current = next
        setSharedRounds(next)
      }
      if (markers.current?.has(id)) mark(id, false)
      outcome(id)
      setRecent((rows) => rows.filter((row) => row.question_id !== id))
      await refresh()
    } catch {
      if (controller.signal.aborted) return
      update(id, prior ? { controller, phase: prior.phase === 'settled' ? 'settled' : 'verify' } : undefined)
      setProblem(`#${id} 删除失败，请刷新核对后重试。`)
    }
  }

  return { recent, state, problem, syncError, outcomes, marked, sharedRounds, active, refresh, identify, discard }
}
