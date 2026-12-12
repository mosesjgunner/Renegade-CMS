/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SITE-02 PX-15 — hardening sweep regression fixtures.
 *
 * Three folds from the CX-00 ledger, each pinned so it cannot regress
 * silently:
 *  - F1 (CX-01): layout trash/restore — the retention-layer service the
 *    layouts [id] route's POST action calls, plus the trashed predicate
 *    the PATCH guard uses. The end-to-end path (route → store → public
 *    exclusion) is proven in
 *    tests/integration/site02-px15-layout-trash.integration.test.ts.
 *  - F2 (CX-02): the launch center's site icon / social image checklist
 *    leg — attention when neither asset is set, pass when either is.
 *  - F3 (CX-02): the demo-brand leakage sweep — every neutral-starter
 *    component rendered with empty props (what a freshly inserted block
 *    shows) must carry no external URL, no real email address, and no
 *    first-party brand identity. PX-00 found a donation default carrying
 *    a real site's identity; PX-04 cleaned it; this fixture is the lock.
 */
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Payload } from 'payload'

import { isLayoutTrashed, setLayoutTrashed } from '../../src/modules/presentation/composition'
import { themes } from '../../src/modules/presentation/registry'
import { buildLaunchReport } from '../../src/modules/site-health/service'

describe('PX-15 F1 — layout trash service', () => {
  const fakeStore = (doc: Record<string, any>) => {
    const updates: Array<Record<string, any>> = []
    const payload = {
      findByID: async () => doc,
      update: async ({ data }: any) => {
        updates.push(data)
        Object.assign(doc, data)
        return doc
      },
    } as unknown as Payload
    return { payload, updates }
  }

  it('isLayoutTrashed reads only the tombstone mode', () => {
    expect(isLayoutTrashed({ retentionMode: 'tombstone' })).toBe(true)
    expect(isLayoutTrashed({ retentionMode: 'permanent' })).toBe(false)
    expect(isLayoutTrashed({ retentionMode: 'archive' })).toBe(false)
    expect(isLayoutTrashed({})).toBe(false)
  })

  it('trash sets the tombstone retention layer and removes from discovery', async () => {
    const doc: Record<string, any> = { id: 'l1', retentionMode: 'permanent' }
    const { payload, updates } = fakeStore(doc)
    const result = await setLayoutTrashed(payload, { layoutId: 'l1', trashed: true })
    expect(result).toEqual({ id: 'l1', trashed: true })
    expect(updates).toEqual([{ retentionMode: 'tombstone', removeFromDiscovery: true }])
    expect(doc.retentionMode).toBe('tombstone')
  })

  it('restore returns permanent retention; both directions are idempotent', async () => {
    const doc: Record<string, any> = {
      id: 'l1',
      retentionMode: 'tombstone',
      removeFromDiscovery: true,
    }
    const { payload, updates } = fakeStore(doc)
    await setLayoutTrashed(payload, { layoutId: 'l1', trashed: true })
    expect(updates).toHaveLength(0)
    const result = await setLayoutTrashed(payload, { layoutId: 'l1', trashed: false })
    expect(result).toEqual({ id: 'l1', trashed: false })
    expect(updates).toEqual([{ retentionMode: 'permanent', removeFromDiscovery: false }])
    await setLayoutTrashed(payload, { layoutId: 'l1', trashed: false })
    expect(updates).toHaveLength(1)
  })
})

describe('PX-15 F2 — launch center site icon / social image check', () => {
  const fakePayload = (globalDoc: Record<string, any>) => {
    const stores: Record<string, any[]> = {
      sites: [{ id: 'site-1', name: 'Fixture Site' }],
      'page-layouts': [],
      'quality-issues': [],
      'quality-scans': [],
      'form-definitions': [],
    }
    const collections: Record<string, unknown> = {}
    for (const slug of Object.keys(stores)) collections[slug] = {}
    return {
      collections,
      find: async ({ collection }: any) => ({
        docs: stores[collection] ?? [],
        totalDocs: (stores[collection] ?? []).length,
      }),
      findByID: async ({ collection, id }: any) =>
        (stores[collection] ?? []).find((doc) => String(doc.id) === String(id)),
      findGlobal: async () => globalDoc,
    } as unknown as Payload
  }

  it('is attention when neither a logo nor a default social image is set', async () => {
    const report = await buildLaunchReport(fakePayload({}), { siteId: 'site-1' })
    const check = report.checks.find((entry) => entry.id === 'site-icon-social')
    expect(check).toBeDefined()
    expect(check?.state).toBe('attention')
    expect(check?.repairUrl).toBe('/admin/globals/site-settings')
  })

  it('passes when a logo is set, and when only a social image is set', async () => {
    const withLogo = await buildLaunchReport(fakePayload({ logo: 'media-1' }), { siteId: 'site-1' })
    expect(withLogo.checks.find((entry) => entry.id === 'site-icon-social')?.state).toBe('pass')
    const withSocial = await buildLaunchReport(fakePayload({ defaultSocialImage: 'media-2' }), {
      siteId: 'site-1',
    })
    const check = withSocial.checks.find((entry) => entry.id === 'site-icon-social')
    expect(check?.state).toBe('pass')
    expect(check?.detail).toContain('default social image')
    const withFavicon = await buildLaunchReport(fakePayload({ favicon: 'media-3' }), {
      siteId: 'site-1',
    })
    const faviconCheck = withFavicon.checks.find((entry) => entry.id === 'site-icon-social')
    expect(faviconCheck?.state).toBe('pass')
    expect(faviconCheck?.detail).toContain('favicon')
  })
})

describe('PX-15 F3 — demo-brand leakage sweep (neutral starter, empty props)', () => {
  const registry = themes['neutral-starter'].componentRegistry
  const brandStrings = ['Renegade Party', 'FartWATER', 'Sweatshop', 'FUBAR', 'renegadeparty.org']
  const rendered = new Map<string, string>()
  const unrenderable: string[] = []

  for (const [id, definition] of Object.entries(registry)) {
    try {
      const markup = renderToStaticMarkup(<>{definition.render({})}</>)
      rendered.set(id, markup)
    } catch {
      unrenderable.push(id)
    }
  }

  it('renders the overwhelming majority of the registry with empty props', () => {
    // The sweep is only meaningful if it actually covers the shelf:
    // a silent drop in coverage is itself a failure.
    expect(rendered.size).toBeGreaterThanOrEqual(60)
    expect(rendered.size + unrenderable.length).toBe(Object.keys(registry).length)
  })

  it('no rendered default carries an external URL', () => {
    const offenders = [...rendered.entries()]
      .filter(([, markup]) => /https?:\/\//i.test(markup))
      .map(([id]) => id)
    expect(offenders).toEqual([])
  })

  it('no rendered default carries a real email address', () => {
    const emailPattern = /[\w.+-]+@[\w-]+\.[\w.]+/g
    const offenders = [...rendered.entries()].flatMap(([id, markup]) =>
      (markup.match(emailPattern) ?? [])
        .filter((email) => !/@example\.(com|org|net)$/i.test(email))
        .map((email) => `${id}: ${email}`),
    )
    expect(offenders).toEqual([])
  })

  it('no rendered default carries a first-party brand identity', () => {
    const offenders = [...rendered.entries()].flatMap(([id, markup]) =>
      brandStrings.filter((brand) => markup.includes(brand)).map((brand) => `${id}: ${brand}`),
    )
    expect(offenders).toEqual([])
  })
})
