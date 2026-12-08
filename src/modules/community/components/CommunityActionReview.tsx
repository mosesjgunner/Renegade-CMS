'use client'

import { useEffect, useId, useRef, type ReactNode } from 'react'

export function CommunityActionReview({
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
  const heading = useId()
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
      aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault()
        onCancel()
      }}
      style={{ width: 'min(36rem, calc(100vw - 2rem))' }}
      className="max-h-[90vh] rounded-xl border bg-white p-6 text-stone-950 backdrop:bg-black/60 dark:bg-stone-950 dark:text-stone-50"
    >
      <h2 id={heading} className="text-lg font-bold">
        {title}
      </h2>
      <div className="my-4 space-y-3 break-words">{children}</div>
      <div className="flex flex-wrap gap-3">
        <button ref={cancel} type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!canConfirm}
          onClick={onConfirm}
        >
          {confirmLabel}
        </button>
      </div>
    </dialog>
  )
}
