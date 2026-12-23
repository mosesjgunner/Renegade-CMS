import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { renderLayout, validateLayout } from '../../src/modules/public/page-builder'
import {
  RENEGADECMS_NAVIGATION,
  buildRenegadeHomepageBlocks,
  buildRenegadeHomepageLayout,
} from '../../src/modules/public/renegadecms-home'

const SITE_ID = 'site-renegadecms-test'

describe('WEBSITES-01 renegadecms.com homepage (dogfood slice)', () => {
  it('validates clean against the shipped block registry — no unknown or illegal blocks', () => {
    const { layout, errors } = validateLayout(buildRenegadeHomepageLayout(SITE_ID))
    expect(errors).toEqual([])
    expect(layout.blocks.map((block) => block.id)).toEqual([
      'home-hero',
      'home-features',
      'home-owning',
      'home-phone',
      'home-pricing',
      'home-steps',
      'home-faq',
      'home-cta',
    ])
    expect(layout.unknownBlocks).toEqual([])
    expect(layout.path).toBe('/')
    expect(layout.status).toBe('published')
  })

  it('renders the whole homepage with every section present and nothing unavailable', () => {
    const { layout } = validateLayout(buildRenegadeHomepageLayout(SITE_ID))
    const html = renderToStaticMarkup(renderLayout(layout))
    for (const copy of [
      'Your content. Your audience. Your business. Yours.',
      'Content Creator Operating System',
      'Everything a creator runs on, in one place',
      'Podcasting, built in',
      'Renting vs. owning',
      'Pack up the whole install and move it',
      'Run it from your phone',
      'Start free. Pay when it pays you.',
      'Yours, all the way down',
      'Straight answers',
      'Start with an idea. Keep what you build.',
    ]) {
      expect(html).toContain(copy)
    }
    expect(html).not.toContain('data-unavailable-component')
    expect(html).not.toContain('This section is unavailable.')
    // Exactly one h1 on the page, and it is the hero.
    expect(html.match(/<h1/g)).toHaveLength(1)
  })

  it('holds the copy guardrails: renting vs. owning with no competitor anchor, whole-dollar prices only', () => {
    const layout = buildRenegadeHomepageLayout(SITE_ID)
    const text = JSON.stringify(layout.blocks)
    expect(text).not.toMatch(/wordpress/i)
    expect(text).toContain('$8')
    expect(text).toContain('$14')
    // No fractional prices anywhere in the homepage copy.
    expect(text).not.toMatch(/\$\d+\.\d{2}/)
  })

  it('is phone-first at 375px: nothing hidden from mobile, no fixed pixel widths, wide table scrolls in its region', () => {
    const blocks = buildRenegadeHomepageBlocks(SITE_ID)
    for (const block of blocks) {
      expect(block.visible?.mobile, `${block.id} must not hide from phones`).not.toBe(false)
    }
    const { layout } = validateLayout(buildRenegadeHomepageLayout(SITE_ID))
    const html = renderToStaticMarkup(renderLayout(layout))
    // No inline fixed widths and no fixed-width utility classes that
    // could force horizontal overflow on a 375px phone.
    expect(html).not.toMatch(/style="[^"]*width:\s*(3[8-9]\d|[4-9]\d\d|\d{4,})px/)
    expect(html).not.toMatch(/\bw-\[\d+px\]/)
    expect(html).not.toMatch(/\bmin-w-\[\d+px\]/)
    // The one wide element — the comparison table — renders inside the
    // codebase's intentionally-scrollable region, so it scrolls within
    // itself instead of pushing the page sideways.
    expect(html).toContain('rg-table-scroll')
  })

  it('keeps every internal link inside the site map', () => {
    const allowed = new Set([
      '/',
      ...RENEGADECMS_NAVIGATION.map((item) => item.href),
      '/features',
      '/pages',
      '/podcasting',
      '/pricing',
      '/about',
      '/contact',
    ])
    const hrefs: string[] = []
    const walk = (value: unknown) => {
      if (!value || typeof value !== 'object') return
      if (Array.isArray(value)) return value.forEach(walk)
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        if (key === 'href' && typeof child === 'string') hrefs.push(child)
        else walk(child)
      }
    }
    walk(buildRenegadeHomepageBlocks(SITE_ID))
    expect(hrefs.length).toBeGreaterThan(0)
    for (const href of hrefs) expect(allowed.has(href), `unexpected href ${href}`).toBe(true)
  })
})
