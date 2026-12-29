import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { Conflict, deleteQuestion, labels, review, type Change } from '../../api/notebook'
import { MissingQuestion } from '../../api/question'
import { publishUpdate, subscribeUpdates } from '../../api/notebookEvents'

export type Actions = ReturnType<typeof useReview>
type Notice = { message: string; undo?: Change }

/** 切换查询或收到写入通知时立即取消旧读请求，区分删除未成功和已删除但重读失败。 */
export function useResource<T>(key: string, actions: Actions, read: (signal: AbortSignal) => Promise<T>) {
  const { revision, removed } = actions
  const [result, setResult] = useState<{ key: string; revision: number; data?: T; error?: string; missing?: boolean }>()
  const synced = useRef(removed)
  const load = useEffectEvent(read)
  useLayoutEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    load(signal).then(data => {
      if (signal.aborted) return
      synced.current = removed
      setResult({ key, revision, data })
    }).catch(reason => {
      if (signal.aborted) return
      const error = synced.current !== removed ? '题目已删除，刷新失败' : '加载失败，请稍后重试'
      const missing = reason instanceof MissingQuestion
      setResult(old => ({
        key, revision, error, missing,
        data: !missing && key.startsWith('detail:') && old?.key === key ? old.data : undefined,
      }))
    })
    return () => controller.abort()
  }, [key, revision, removed])
  const data = result?.key === key ? result.data : undefined
  const loading = key !== result?.key || revision !== result.revision
  return { data, loading, missing: result?.missing, error: loading ? undefined : result.error }
}

/** 复习保留一份可撤销回执，删除按题号独立加锁。 */
export function useReview() {
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [notice, notify] = useState<Notice>()
  const writing = useRef(false)
  const pending = useRef(new Set<number>())
  const deleted = useRef(new Set<number>())
  const [deleting, setDeleting] = useState(pending.current)
  const [removed, setRemoved] = useState(deleted.current)

  /** 刷新已挂载的总览、列表和详情。 */
  function refresh() {
    setRevision(previous => previous + 1)
  }

  useLayoutEffect(() => {
    const unsubscribe = subscribeUpdates(update => {
      if (update.type === 'delete') {
        deleted.current = new Set(deleted.current).add(update.id)
        setRemoved(deleted.current)
        notify(current => current?.undo?.id === update.id ? undefined : current)
      }
      refresh()
    })
    /** 从后台返回时重新取得题目版本，编辑器保留本地草稿。 */
    function visible() {
      if (!document.hidden) refresh()
    }
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('focus', refresh)
    return () => {
      unsubscribe()
      document.removeEventListener('visibilitychange', visible)
      window.removeEventListener('focus', refresh)
    }
  }, [])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => notify(undefined), 5000)
    return () => window.clearTimeout(timer)
  }, [notice])

  /** 删除成功后才移除卡片；即使已经离开错题本，也要通知当前页面重读。 */
  async function discard(id: number) {
    if (pending.current.has(id) || deleted.current.has(id)) return
    pending.current = new Set(pending.current).add(id)
    setDeleting(pending.current)
    try {
      const result = await deleteQuestion(id)
      publishUpdate({ type: 'delete', id })
      notify({ message: result === 'deleted' ? '已删除题目 #' + id : '题目 #' + id + ' 已不存在' })
    } catch {
      if (!deleted.current.has(id)) notify({ message: '题目 #' + id + ' 删除未确认，请刷新核对后重试' })
    } finally {
      const next = new Set(pending.current)
      next.delete(id)
      pending.current = next
      setDeleting(next)
    }
  }

  /** 已删除的题目不接纳迟到的复习回执，原有撤销也不能写入。 */
  async function change(input: Change, undo = false) {
    if (writing.current || pending.current.has(input.id) || deleted.current.has(input.id)) return
    writing.current = true
    setBusy(true)
    notify(undefined)
    try {
      const receipt = await review(undo ? { ...input, from_status: input.to_status, to_status: input.from_status } : input)
      const { id, to_status } = receipt
      if (deleted.current.has(id)) return
      notify(undo ? { message: '已撤销第 ' + id + ' 题的操作' } : {
        message: '已将第 ' + id + ' 题设为「' + labels[to_status] + '」',
        undo: receipt,
      })
    } catch (reason) {
      if (!deleted.current.has(input.id)) {
        notify({ message: reason instanceof Conflict ? '复习状态已变化，正在刷新' : '未收到更新回执，请核对最新状态' })
      }
    } finally {
      writing.current = false
      setBusy(false)
      publishUpdate({ type: 'review', id: input.id })
    }
  }

  return { revision, refresh, busy, notice, change, discard, deleting, removed }
}
