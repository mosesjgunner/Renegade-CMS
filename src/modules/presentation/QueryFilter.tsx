'use client'

import { useRef, useState, type ReactNode } from 'react'

/**
 * Visitor filtering for the PX-08 query surfaces (`publisher.query-list`
 * tag filter, `publisher.portfolio-grid` kind filter). Progressive
 * shape, the Tabs rule: the server renders every item visible, so the
 * surface is complete with no JavaScript; this island only toggles
 * the `hidden` property of already-rendered items whose
 * `data-filter-values` do not include the selected filter. It never
 * fetches — the projected set is bounded (≤ 24 items) by the query
 * adapters, so filtering is a presentation concern over data the page
 * already honestly has. Chips are real buttons with `aria-pressed`;
 * a polite live region reports the visible count.
 */
export function QueryFilter({
  label,
  filters,
  children,
}: {
  label: string
  filters: readonly string[]
  children: ReactNode
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState<string | null>(null)
  const [status, setStatus] = useState('')

  const apply = (next: string | null) => {
    setActive(next)
    const root = rootRef.current
    if (!root) return
    const items = root.querySelectorAll<HTMLElement>('[data-filter-item]')
    let visible = 0
    items.forEach((item) => {
      const values = (item.dataset.filterValues ?? '').split('|').filter(Boolean)
      const show = next === null || values.includes(next)
      item.hidden = !show
      if (show) visible += 1
    })
    setStatus(
      next === null
        ? `Showing all ${items.length} items.`
        : `Showing ${visible} of ${items.length} items.`,
    )
  }

  return (
    <div ref={rootRef} className="rg-query-filter">
      <div className="rg-query-filter-chips" role="group" aria-label={label}>
        <button
          type="button"
          className="rg-query-chip"
          aria-pressed={active === null}
          onClick={() => apply(null)}
        >
          All
        </button>
        {filters.map((filter) => (
          <button
            key={filter}
            type="button"
            className="rg-query-chip"
            aria-pressed={active === filter}
            onClick={() => apply(active === filter ? null : filter)}
          >
            {filter}
          </button>
        ))}
      </div>
      <p className="rg-query-filter-status" aria-live="polite">
        {status}
      </p>
      {children}
    </div>
  )
}
