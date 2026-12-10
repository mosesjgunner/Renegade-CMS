'use client'

import { useState } from 'react'

/**
 * PERF-08: progressive reveal ("windowing") for large client lists.
 *
 * Several admin/creator surfaces rendered every row of a large
 * collection into the DOM at once (the media library API can return
 * up to 5,000 assets; the media command center up to 1,000). The
 * initial render only needs the first page; the rest is one click
 * away. This hook tracks how many items are revealed:
 *
 * - starts at `pageSize`;
 * - `showMore()` reveals one more page (clamped at the total);
 * - changing `resetKey` (a new search, filter set, or result set)
 *   restarts the reveal at one page — via React's derived-state
 *   pattern, so no effect and no extra render pass is involved.
 *
 * Item identity is the caller's keys, unchanged; the reveal only
 * slices the array, so focus, keyboard navigation and
 * screen-reader order are preserved (the control reports
 * "Showing X of Y" through the caller's status text).
 */
export function nextRevealCount(current: number, total: number, step: number): number {
  return Math.min(total, current + step)
}

export function useProgressiveReveal(resetKey: string, total: number, pageSize = 60) {
  const [state, setState] = useState(() => ({ key: resetKey, count: pageSize }))
  if (state.key !== resetKey) {
    setState({ key: resetKey, count: pageSize })
  }
  const visibleCount = Math.min(state.count, total)
  const hasMore = visibleCount < total
  const showMore = () =>
    setState((current) => ({
      key: current.key,
      count: nextRevealCount(current.count, total, pageSize),
    }))
  return { visibleCount, hasMore, showMore }
}
