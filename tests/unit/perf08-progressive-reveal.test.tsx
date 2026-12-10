import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { MediaPicker, MediaResultList, type PickableMedia } from '@/modules/media/MediaPicker'
import { nextRevealCount } from '@/hooks/useProgressiveReveal'

/**
 * PERF-08: progressive reveal bounds the initial DOM of the media
 * picker list. The library endpoint can return up to 5,000 assets;
 * before this change every one rendered as a list item on open.
 */
function makeMedia(count: number): PickableMedia[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `media-${i}`,
    title: `Asset ${i}`,
    altText: '',
    caption: '',
    mimeType: 'image/png',
    sizeBytes: 1024,
    processingState: 'ready',
    url: `/media/${i}.png`,
  }))
}

function countCards(html: string): number {
  return (html.match(/data-testid="media-card-/g) ?? []).length
}

describe('PERF-08 progressive reveal', () => {
  it('nextRevealCount advances by a page and clamps at the total', () => {
    expect(nextRevealCount(60, 5000, 60)).toBe(120)
    expect(nextRevealCount(4980, 5000, 60)).toBe(5000)
    expect(nextRevealCount(5000, 5000, 60)).toBe(5000)
    expect(nextRevealCount(0, 30, 60)).toBe(30)
  })

  it('renders only the revealed window of a 5,000-item result set', () => {
    const html = renderToStaticMarkup(
      <MediaResultList
        media={makeMedia(5000)}
        visibleCount={60}
        selectedId={undefined}
        onSelect={vi.fn()}
      />,
    )
    expect(countCards(html)).toBe(60)
    expect(html).toContain('data-testid="media-card-media-0"')
    expect(html).toContain('data-testid="media-card-media-59"')
    expect(html).not.toContain('data-testid="media-card-media-60"')
  })

  it('renders everything when the window covers the result set', () => {
    const html = renderToStaticMarkup(
      <MediaResultList
        media={makeMedia(45)}
        visibleCount={60}
        selectedId="media-3"
        onSelect={vi.fn()}
      />,
    )
    expect(countCards(html)).toBe(45)
    // Selection semantics are unchanged by the window.
    expect(html).toContain('aria-pressed="true"')
  })

  it('preserves item order (stable identity for keyboard/SR navigation)', () => {
    const media = makeMedia(10)
    const html = renderToStaticMarkup(
      <MediaResultList media={media} visibleCount={10} onSelect={vi.fn()} />,
    )
    const positions = media.map((m) => html.indexOf(`media-card-${m.id}"`))
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
  })
})

describe('Media picker status region identity (MED-EXT-02 collision fix)', () => {
  it('names the picker status region so role queries can disambiguate it', () => {
    // The picker is embedded in host screens that carry their own
    // role="status" (e.g. Graphics Studio's "Layers saved"). Before
    // this fix the picker's bare status made page-level
    // getByRole('status') resolve to two elements (Playwright
    // strict-mode violation in MED-EXT-02). The region keeps
    // role="status" (polite live announcements of the result count
    // are PERF-08's a11y intent) and gains a stable accessible name.
    const html = renderToStaticMarkup(<MediaPicker siteId="site-1" onSelect={vi.fn()} />)
    expect(html).toContain('<p role="status" aria-label="Media picker results">Loading media…</p>')
  })
})
