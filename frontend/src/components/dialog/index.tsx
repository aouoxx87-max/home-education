import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
import './dialog.css'

interface Props {
  title: string
  onClose: () => void
  children: ReactNode
}

export function Dialog({ title, onClose, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null)

  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  return (
    <dialog ref={ref} onCancel={onClose} aria-labelledby="dialog-title"
      onClick={event => { if (event.target === event.currentTarget) onClose() }}>
      <div className="dialog-content">
        <button aria-label="关闭" className="icon-button close" onClick={onClose}><X /></button>
        <h2 id="dialog-title">{title}</h2>
        {children}
      </div>
    </dialog>
  )
}
