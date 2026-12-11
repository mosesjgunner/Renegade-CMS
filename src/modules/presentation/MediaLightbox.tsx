'use client'

import { useRef, useState, type MouseEvent, type ReactNode } from 'react'

import { KitIcon } from './icons'

type LightboxItem = { src: string; alt: string; caption: string }

/**
 * Lightbox for the SITE-02 PX-05 media components (the gallery's
 * opt-in lightbox mode; carousel slides when the carousel's lightbox
 * option is on).
 *
 * Platform-first: the viewer is a native `<dialog>` — `showModal()`
 * supplies the focus trap, the Escape-to-close behavior, and focus
 * return to the invoking button with no library code. Server markup
 * marks each enlargeable image with a `<button data-lightbox>` that
 * wraps it and carries `data-caption`; this island only wires the
 * clicks. Without JavaScript the buttons are inert and the images
 * remain fully visible in place — the lightbox enhances, it never
 * gates the content. The image shown is the rendition the page
 * already rendered (its `currentSrc`), so opening the lightbox makes
 * no new network request for a different asset.
 */
export function MediaLightbox({ label, children }: { label: string; children: ReactNode }) {
  const rootRef = useRef<HTMLDivElement>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [items, setItems] = useState<LightboxItem[]>([])
  const [current, setCurrent] = useState(0)

  const openFrom = (event: MouseEvent<HTMLDivElement>) => {
    const trigger = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-lightbox]')
    if (!trigger || !rootRef.current) return
    const triggers = [...rootRef.current.querySelectorAll<HTMLButtonElement>('[data-lightbox]')]
    const collected = triggers.map((button) => {
      const img = button.querySelector('img')
      return {
        src: img?.currentSrc || img?.src || '',
        alt: img?.alt || '',
        caption: button.dataset.caption || '',
      }
    })
    const at = triggers.indexOf(trigger)
    if (at < 0) return
    setItems(collected)
    setCurrent(at)
    dialogRef.current?.showModal()
  }

  const step = (delta: number) => {
    if (items.length === 0) return
    setCurrent((value) => (value + delta + items.length) % items.length)
  }

  const active = items[current]

  return (
    <div className="rg-lightbox-root" ref={rootRef} onClick={openFrom}>
      {children}
      <dialog
        className="rg-lightbox"
        ref={dialogRef}
        aria-label={label}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft') step(-1)
          if (event.key === 'ArrowRight') step(1)
        }}
      >
        {active ? (
          <figure className="rg-lightbox-figure">
            {/* The lightbox shows the rendition already on the page. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={active.src} alt={active.alt} />
            {active.caption ? <figcaption>{active.caption}</figcaption> : null}
          </figure>
        ) : null}
        <div className="rg-lightbox-controls">
          <button
            type="button"
            className="rg-lightbox-button"
            aria-label="Previous image"
            onClick={() => step(-1)}
          >
            <KitIcon name="chevron-left" />
          </button>
          <span className="rg-lightbox-count" aria-live="polite">
            {items.length ? `${current + 1} of ${items.length}` : ''}
          </span>
          <button
            type="button"
            className="rg-lightbox-button"
            aria-label="Next image"
            onClick={() => step(1)}
          >
            <KitIcon name="chevron-right" />
          </button>
          <button
            type="button"
            className="rg-lightbox-button"
            aria-label="Close lightbox"
            onClick={() => dialogRef.current?.close()}
          >
            <KitIcon name="close" />
          </button>
        </div>
      </dialog>
    </div>
  )
}
