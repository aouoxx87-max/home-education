import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Conflict, labels, review, type Change } from '../../api/notebook'

export type Actions = ReturnType<typeof useReview>
type Notice = { message: string; undo?: Change }

/** 每个读请求只提交当前条件、当前刷新代次的结果。同条件重读保留页面高度。 */
export function useResource<T>(key: string, revision: number, read: (signal: AbortSignal) => Promise<T>) {
  const [result, setResult] = useState<{ key: string; revision: number; data?: T }>()
  const load = useEffectEvent(read)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    load(signal).then(data => {
      if (!signal.aborted) setResult({ key, revision, data })
    }).catch(() => {
      if (!signal.aborted) setResult({ key, revision })
    })
    return () => controller.abort()
  }, [key, revision])
  const data = result?.key === key ? result.data : undefined
  const loading = key !== result?.key || revision !== result.revision
  return { data, loading, failed: !loading && !data }
}

/** 页面共享操作锁和撤销回执，跨标签页只传变更通知，始终从服务端重新取数。 */
export function useReview() {
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [notice, notify] = useState<Notice>()
  const writing = useRef(false)

  /** 刷新已挂载的总览、列表和详情。 */
  function refresh() {
    setRevision(previous => previous + 1)
  }

  useEffect(() => {
    const channel = new BroadcastChannel('xiaoxiao-review')
    channel.onmessage = refresh
    window.addEventListener('focus', refresh)
    window.addEventListener('notebook-change', refresh)
    return () => {
      channel.close()
      window.removeEventListener('focus', refresh)
      window.removeEventListener('notebook-change', refresh)
    }
  }, [])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => notify(undefined), 5000)
    return () => window.clearTimeout(timer)
  }, [notice])

  /** 写操作可以晚于卡片移出或离开页面，回执仅用于提示，绝不覆盖当前题。 */
  async function change(input: Change, undo = false) {
    if (writing.current) return
    writing.current = true
    setBusy(true)
    notify(undefined)
    try {
      const { id, from_status, to_status } = await review(input)
      notify(undo ? { message: '已撤销第 ' + id + ' 题的操作' } : {
        message: '已将第 ' + id + ' 题设为「' + labels[to_status] + '」',
        undo: { id, from_status: to_status, to_status: from_status },
      })
    } catch (reason) {
      notify({ message: reason instanceof Conflict ? '复习状态已变化，正在刷新' : '未收到更新回执，请核对最新状态' })
    } finally {
      writing.current = false
      setBusy(false)
      window.dispatchEvent(new Event('notebook-change'))
      const channel = new BroadcastChannel('xiaoxiao-review')
      channel.postMessage(input.id)
      channel.close()
    }
  }

  return { revision, refresh, busy, notice, change }
}
