'use client'

import { useEffect, useId, useRef, type ReactNode } from 'react'

export type AccordionItem = { id: string; title: string; body: ReactNode }

/**
 * Accordion chrome for `publisher.accordion` (SITE-02 PX-06) — the
 * styled, ARIA-complete counterpart to `publisher.faq`'s native
 * <details>/<summary> accordion (which stays valid and JS-free).
 *
 * Progressive shape, the MotionReveal rule: the server render shows
 * every panel expanded with `aria-expanded="true"` stated truthfully;
 * this island then applies the configured initial state (first item
 * open, or all closed) and the APG accordion keyboard pattern —
 * ArrowUp/ArrowDown/Home/End move between header buttons, Enter and
 * Space toggle natively as button activation. `allowMultiple`
 * controls whether opening one item closes the others. Header titles
 * are styled text inside the buttons, not headings: the registry's
 * one-heading-per-component contract (RC4-03) reserves the heading
 * for the block's own title.
 */
export function Accordion({
  allowMultiple = false,
  openFirst = false,
  items,
}: {
  allowMultiple?: boolean
  openFirst?: boolean
  items: AccordionItem[]
}) {
  const ref = useRef<HTMLDivElement>(null)
  const baseId = useId().replaceAll(':', '')

  useEffect(() => {
    const root = ref.current
    if (!root) return
    const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('.rg-accordion-button'))
    if (buttons.length === 0) return

    const setOpen = (button: HTMLButtonElement, open: boolean) => {
      button.setAttribute('aria-expanded', open ? 'true' : 'false')
      const panelId = button.getAttribute('aria-controls')
      const panel = Array.from(root.querySelectorAll<HTMLElement>('.rg-accordion-panel')).find(
        (candidate) => candidate.id === panelId,
      )
      if (!panel) return
      if (open) panel.removeAttribute('hidden')
      else panel.setAttribute('hidden', '')
    }
    const toggle = (button: HTMLButtonElement) => {
      const willOpen = button.getAttribute('aria-expanded') !== 'true'
      if (willOpen && !allowMultiple)
        for (const other of buttons) if (other !== button) setOpen(other, false)
      setOpen(button, willOpen)
    }
    const onClick = (event: Event) => toggle(event.currentTarget as HTMLButtonElement)
    const onKeyDown = (event: KeyboardEvent) => {
      const index = buttons.indexOf(event.currentTarget as HTMLButtonElement)
      if (index < 0) return
      let next: number | null = null
      if (event.key === 'ArrowDown') next = (index + 1) % buttons.length
      else if (event.key === 'ArrowUp') next = (index - 1 + buttons.length) % buttons.length
      else if (event.key === 'Home') next = 0
      else if (event.key === 'End') next = buttons.length - 1
      if (next === null) return
      event.preventDefault()
      buttons[next].focus()
    }
    buttons.forEach((button) => {
      button.addEventListener('click', onClick)
      button.addEventListener('keydown', onKeyDown)
    })
    buttons.forEach((button, index) => setOpen(button, openFirst && index === 0))
    return () => {
      buttons.forEach((button) => {
        button.removeEventListener('click', onClick)
        button.removeEventListener('keydown', onKeyDown)
      })
    }
  }, [allowMultiple, openFirst, items])

  if (items.length === 0) return null
  return (
    <div className="rg-accordion" ref={ref}>
      {items.map((item) => (
        <div className="rg-accordion-item" key={item.id}>
          <button
            type="button"
            className="rg-accordion-button"
            id={`${baseId}-button-${item.id}`}
            aria-expanded={true}
            aria-controls={`${baseId}-panel-${item.id}`}
          >
            {item.title}
          </button>
          <div
            role="region"
            className="rg-accordion-panel"
            id={`${baseId}-panel-${item.id}`}
            aria-labelledby={`${baseId}-button-${item.id}`}
          >
            {item.body}
          </div>
        </div>
      ))}
    </div>
  )
}
