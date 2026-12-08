'use client'
import { useEffect, useId, useRef, type ReactNode } from 'react'

export function CommunicationsReviewDialog({
  title,
  confirmLabel,
  onCancel,
  onConfirm,
  children,
  canConfirm = true,
}: {
  title: string
  confirmLabel: string
  onCancel: () => void
  onConfirm: () => void
  children: ReactNode
  canConfirm?: boolean
}) {
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const opener = document.activeElement
    const element = dialog.current
    element?.showModal()
    cancel.current?.focus()
    return () => {
      if (element?.open) element.close()
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [])
  return (
    <dialog
      ref={dialog}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault()
        onCancel()
      }}
      style={{ maxWidth: 'min(38rem, calc(100vw - 2rem))', padding: 24, borderRadius: 10 }}
    >
      <h2 id={id}>{title}</h2>
      {children}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 16 }}>
        <button ref={cancel} type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" disabled={!canConfirm} onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </dialog>
  )
}
