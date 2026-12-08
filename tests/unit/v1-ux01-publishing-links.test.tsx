import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import PublishingLinks from '../../src/modules/admin/PublishingLinks'
import payloadConfig from '../../src/payload.config'
import { loadConfig } from '../../src/modules/core/config'
import { gatePayloadRegistrations, parseEnabledModules } from '../../src/modules/module-registry'
import { registeredPayloadDomains } from '../../src/modules/payload-domains'

/**
 * V1-UX-01 — link↔registration consistency for the Payload admin nav
 * (PublishingLinks, rendered as a Payload beforeNavLinks component).
 *
 * Two claims, checked against the REAL registration machinery
 * (registeredPayloadDomains + gatePayloadRegistrations +
 * parseEnabledModules — the same calls src/payload.config.ts makes):
 *
 * 1. Every href the nav renders resolves to a known route: a Payload
 *    custom view path from the built config, a Payload collection
 *    route for a collection registered in that profile, or a known
 *    frontend route.
 * 2. Each module-gated link is present iff its gating collection is
 *    registered in that profile (lean floor vs RENEGADE_MODULES=all).
 *
 * SiteSwitcher is a client component inside PublishingLinks that
 * renders null during SSR, so a plain server render is enough.
 * loadConfig needs env: run via
 *   python3 ~/workspace/with-env.py \
 *     ~/workspace/rc3-wave3-logs/ux00-env.local \
 *     npx vitest run tests/unit/v1-ux01-publishing-links.test.tsx
 */

// Frontend (app-router) routes the nav may legitimately target: the
// (frontend)/admin/* page directories plus the shell-level routes.
const FRONTEND_ROUTES = [
  '/',
  '/admin',
  '/guided-setup',
  '/admin/ai',
  '/admin/audience',
  '/admin/calendar',
  '/admin/catalog',
  '/admin/commerce',
  '/admin/earn',
  '/admin/email-composer',
  '/admin/fulfillment',
  '/admin/migration',
  '/admin/operations',
  '/admin/releases',
  '/admin/social',
  '/admin/telemetry',
  '/admin/workflow',
] as const

/** Module-gated links: gating collection slug → expected href(s). */
const GATED_LINKS: Array<{ collection: string; label: string; hrefs: string[] }> = [
  { collection: 'podcast-shows', label: 'Podcasts', hrefs: ['/admin/collections/podcast-shows'] },
  { collection: 'quality-scans', label: 'Rendered Quality', hrefs: ['/admin/rendered-quality'] },
  {
    collection: 'content-releases',
    label: 'Calendar+Releases',
    hrefs: ['/admin/calendar', '/admin/releases'],
  },
  { collection: 'social-accounts', label: 'Social Distribution', hrefs: ['/admin/social'] },
  { collection: 'email-messages', label: 'Email Composer', hrefs: ['/admin/email-composer'] },
  { collection: 'discussions', label: 'Community Moderation', hrefs: ['/admin/moderation'] },
  { collection: 'products', label: 'Catalog', hrefs: ['/admin/catalog'] },
  { collection: 'orders', label: 'Commerce Operations', hrefs: ['/admin/commerce'] },
  { collection: 'monetization-profiles', label: 'Earn Center', hrefs: ['/admin/earn'] },
  { collection: 'pod-jobs', label: 'POD & Fulfillment', hrefs: ['/admin/fulfillment'] },
  { collection: 'analytics-events', label: 'Telemetry & Experiments', hrefs: ['/admin/telemetry'] },
]

type Profile = { name: string; rawModules: string | undefined }

const PROFILES: Profile[] = [
  { name: 'lean floor (RENEGADE_MODULES unset)', rawModules: undefined },
  { name: 'RENEGADE_MODULES=all', rawModules: 'all' },
]

function registeredSlugs(rawModules: string | undefined): Set<string> {
  const gated = gatePayloadRegistrations(registeredPayloadDomains(loadConfig()), {
    enabled: parseEnabledModules(rawModules),
    allowUnsafeCollectionCount: true,
  })
  return new Set(gated.collections.map((collection) => collection.slug))
}

async function payloadViewPaths(): Promise<string[]> {
  const config = (await payloadConfig) as unknown as {
    admin?: { components?: { views?: Record<string, { path?: string }> } }
  }
  const views = config.admin?.components?.views ?? {}
  return Object.values(views)
    .map((view) => view.path)
    .filter((p): p is string => Boolean(p))
    .map((p) => (p === '/' ? '/admin' : `/admin${p}`))
}

function renderHrefs(registered: Set<string>): string[] {
  const collections = Object.fromEntries([...registered].map((slug) => [slug, {}]))
  const stub = { collections } as unknown as Parameters<typeof PublishingLinks>[0]['payload']
  const html = renderToString(createElement(PublishingLinks, { payload: stub }))
  return [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]!)
}

describe('V1-UX-01 PublishingLinks link↔registration consistency', () => {
  for (const profile of PROFILES) {
    describe(profile.name, () => {
      it('renders only hrefs that resolve to a known route', async () => {
        const registered = registeredSlugs(profile.rawModules)
        const viewPaths = await payloadViewPaths()
        const known = new Set<string>([
          ...FRONTEND_ROUTES,
          ...viewPaths,
          ...[...registered].map((slug) => `/admin/collections/${slug}`),
        ])
        // The rendered-quality view itself is module-gated in
        // payload.config (quality module): on a profile where its
        // collection is unregistered the view route does not exist.
        if (!registered.has('quality-scans')) known.delete('/admin/rendered-quality')

        const hrefs = renderHrefs(registered)
        expect(hrefs.length).toBeGreaterThan(10)
        const unresolved = hrefs.filter((href) => !known.has(href))
        expect(unresolved, `unresolved hrefs: ${unresolved.join(', ')}`).toEqual([])
      })

      it('shows each module-gated link iff its collection is registered', () => {
        const registered = registeredSlugs(profile.rawModules)
        const hrefs = renderHrefs(registered)
        for (const gated of GATED_LINKS) {
          const shouldShow = registered.has(gated.collection)
          for (const href of gated.hrefs) {
            expect(
              hrefs.includes(href),
              `${profile.name}: ${gated.label} (${href}) should be ${
                shouldShow ? 'present' : 'absent'
              } because ${gated.collection} is ${shouldShow ? 'registered' : 'not registered'}`,
            ).toBe(shouldShow)
          }
        }
      })
    })
  }

  it('the two profiles actually differ (the gating is load-bearing)', () => {
    const lean = registeredSlugs(undefined)
    const all = registeredSlugs('all')
    expect(all.size).toBeGreaterThan(lean.size)
    // At least one gated collection flips between the profiles,
    // otherwise the iff assertions above could pass vacuously.
    const flips = GATED_LINKS.filter(
      (gated) => lean.has(gated.collection) !== all.has(gated.collection),
    )
    expect(flips.length).toBeGreaterThan(0)
  })
})
