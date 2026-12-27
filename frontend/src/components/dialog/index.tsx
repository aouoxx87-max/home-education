import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
import './dialog.css'

interface Props {
  title: string
  onClose: () => void
  locked?: boolean
  children: ReactNode
}

/** 支持叠加查看原图，提交期间阻止背景点击、Escape 和关闭按钮误关。 */
export function Dialog({ title, onClose, children, locked = false }: Props) {
  const titleId = useId()
  const ref = useRef<HTMLDialogElement>(null)

  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  return (
    <dialog ref={ref} onCancel={event => { event.preventDefault(); if (!locked) onClose() }} aria-labelledby={titleId}
      onClick={event => { if (!locked && event.target === event.currentTarget) onClose() }}>
      <div className="dialog-content">
        <button disabled={locked} aria-label="关闭" className="icon-button close" onClick={onClose}><X /></button>
        <h2 id={titleId}>{title}</h2>
        {children}
      </div>
    </dialog>
  )
}
