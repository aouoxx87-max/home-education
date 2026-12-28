import { useCallback, useEffect, useRef, useState } from 'react'
import { confirm, getImage, getPage, identify, type Cut, type Page } from '../../api/multi'

type Progress = { label: string; origin?: number; failed?: boolean }

/** 模型请求只从按钮事件发出，后台或重新进入页面只查询进度。 */
export function useMulti(parent: number) {
  const [image, setImage] = useState<ImageBitmap>()
  const [page, setPage] = useState<Page>()
  const [problem, setProblem] = useState('')
  const [warning, setWarning] = useState('')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<Record<number, Progress>>({})
  const read = useRef<AbortController | null>(null)
  const write = useRef<AbortController | null>(null)

  /** 取消前一份快照，提交中不接纳旧状态。 */
  const refresh = useCallback(async () => {
    if (write.current) return
    read.current?.abort()
    const ctrl = new AbortController()
    read.current = ctrl
    try {
      const next = await getPage(parent, ctrl.signal)
      if (ctrl.signal.aborted) return
      setPage(next)
      setProblem('')
      setProgress(old => Object.fromEntries(Object.entries(old).filter(([index, job]) =>
        job.failed && next.questions[Number(index)]?.status === 0)))
      if (next.phase === 'ready' || next.phase === 'processing') setWarning('')
    } catch (error) {
      if (!ctrl.signal.aborted) setProblem(message(error))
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

  /** 同步锁拦截双击，结束后始终用只读查询核对，回执丢失不重发。 */
  async function send(cuts?: Cut[]) {
    if (!page || write.current || problem) return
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
        setBusy(false)
      }
    }
  }

  /** 最多两题并行，离页不再发送排队中的题，单题失败不重放整批。 */
  async function submit(cuts: Cut[], signal: AbortSignal) {
    setProgress(Object.fromEntries(cuts.map(cut => [cut.position, { label: '排队中' }])))
    const queue = cuts.slice()
    async function consume() {
      while (!signal.aborted && queue.length) {
        const cut = queue.shift()!
        const mark = (value: Progress) => setProgress(old => ({ ...old, [cut.position]: value }))
        mark({ label: '识别中…' })
        try {
          const origin = await confirm(parent, cut, signal)
          if (!signal.aborted) mark({ label: '已入库', origin })
        } catch (error) {
          if (!signal.aborted) mark({ label: message(error), failed: true })
        }
      }
    }
    await Promise.all([consume(), consume()])
  }

  return { image, page, problem, warning, progress, busy, refresh, send }
}

/** 网络异常只引导核对，不推定后端未收到请求。 */
function message(error: unknown) {
  return error instanceof Error && error.name === 'Error' ? error.message : '回执不明，请刷新核对'
}
