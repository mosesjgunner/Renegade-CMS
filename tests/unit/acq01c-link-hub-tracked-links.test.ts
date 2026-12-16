/**
 * ACQ-01C — first-party destination and link-routing tools
 * (charter §6), pure-contract evidence:
 *
 *   - tracked-link keys are opaque, well-formed and carry no data;
 *   - target validation refuses external URLs, protocol-relative
 *     paths, encoded traversal and query/fragment parts — the same
 *     shapes the redirect manager refuses (charter A07);
 *   - tagged destinations follow the analytics UTM policy and keep
 *     the canonical URL untagged;
 *   - visit classification never counts HEAD, prefetch/prerender or
 *     known-bot traffic as a human visit (charter §6.3);
 *   - resolution decisions: revoked/retired/expired fail closed to
 *     gone, a stored target that stopped validating fails closed to
 *     not-found, and an active link redirects to its STORED target
 *     with campaign attribution from the campaign key when present;
 *   - hub tiles: windows, pinned ordering, unsafe internal targets
 *     dropped, external tiles kept as plain external links;
 *   - every landing preset builds a layout the page builder’s own
 *     validator accepts (charter §6.2 on existing machinery).
 */
import { describe, expect, it } from 'vitest'

import { validateLayout } from '../../src/modules/public/page-builder'
import { isSafeSameSitePath } from '../../src/modules/public/redirect-manager'
import { visibleHubTiles, type HubTileRow } from '../../src/modules/social/link-hub'
import {
  buildLandingPresetLayout,
  LANDING_PRESETS,
  landingPresetById,
} from '../../src/modules/social/landing-presets'
import {
  buildTaggedDestination,
  decideTrackedLinkResolution,
  generateTrackedLinkKey,
  isCountableVisit,
  isTrackedLinkKey,
  sanitizeUtmValue,
} from '../../src/modules/social/tracked-links'

const HUMAN_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'

describe('ACQ-01C tracked-link keys', () => {
  it('generates opaque well-formed keys that carry no data', () => {
    const keys = new Set(Array.from({ length: 50 }, () => generateTrackedLinkKey()))
    expect(keys.size).toBe(50)
    for (const key of keys) expect(isTrackedLinkKey(key)).toBe(true)
    expect(isTrackedLinkKey('trk_short')).toBe(false)
    expect(isTrackedLinkKey('acq_abcdefghjkmnpqrstuvw')).toBe(false)
    expect(isTrackedLinkKey('')).toBe(false)
    expect(isTrackedLinkKey(null)).toBe(false)
  })
})

describe('ACQ-01C target validation (charter A07 fail-closed shapes)', () => {
  it('accepts plain same-site paths', () => {
    expect(isSafeSameSitePath('/articles/welcome')).toBe(true)
    expect(isSafeSameSitePath('/links')).toBe(true)
    expect(isSafeSameSitePath('/')).toBe(true)
  })

  it('refuses external, protocol-relative, encoded and traversal shapes', () => {
    expect(isSafeSameSitePath('https://evil.example/phish')).toBe(false)
    expect(isSafeSameSitePath('http://evil.example')).toBe(false)
    expect(isSafeSameSitePath('//evil.example/phish')).toBe(false)
    expect(isSafeSameSitePath('/%2e%2e/admin')).toBe(false)
    expect(isSafeSameSitePath('/a/../b')).toBe(false)
    expect(isSafeSameSitePath('/ok?next=https://evil.example')).toBe(false)
    expect(isSafeSameSitePath('/ok#fragment')).toBe(false)
    expect(isSafeSameSitePath('/back\\slash')).toBe(false)
    expect(isSafeSameSitePath('')).toBe(false)
    expect(isSafeSameSitePath(null)).toBe(false)
    expect(isSafeSameSitePath(42)).toBe(false)
  })
})

describe('ACQ-01C tagged destinations', () => {
  it('tags the promotional URL and leaves the canonical untagged', () => {
    const tagged = buildTaggedDestination('/articles/welcome', {
      campaign: 'acq_abcdefghjkmnpqrstuvw',
      source: 'instagram-bio',
    })
    expect(tagged).toBe(
      '/articles/welcome?utm_campaign=acq_abcdefghjkmnpqrstuvw&utm_source=instagram-bio&utm_medium=link',
    )
  })

  it('sanitizes UTM values to the policy alphabet', () => {
    expect(sanitizeUtmValue('Instagram Bio!')).toBe('instagram-bio')
    expect(sanitizeUtmValue('  QR Print  ')).toBe('qr-print')
    expect(sanitizeUtmValue('!!!')).toBeNull()
    expect(sanitizeUtmValue('')).toBeNull()
    expect(sanitizeUtmValue(7)).toBeNull()
  })

  it('refuses to tag an unsafe target', () => {
    expect(
      buildTaggedDestination('https://evil.example', { campaign: 'x', source: 'y' }),
    ).toBeNull()
    expect(buildTaggedDestination('//evil.example', { campaign: 'x', source: 'y' })).toBeNull()
  })
})

describe('ACQ-01C visit classification', () => {
  it('counts an ordinary browser GET', () => {
    expect(isCountableVisit({ method: 'GET', userAgent: HUMAN_UA })).toBe(true)
  })

  it('never counts HEAD, prefetch, prerender or bots', () => {
    expect(isCountableVisit({ method: 'HEAD', userAgent: HUMAN_UA })).toBe(false)
    expect(isCountableVisit({ method: 'POST', userAgent: HUMAN_UA })).toBe(false)
    expect(isCountableVisit({ method: 'GET', userAgent: HUMAN_UA, secPurpose: 'prefetch' })).toBe(
      false,
    )
    expect(isCountableVisit({ method: 'GET', userAgent: HUMAN_UA, purpose: 'prerender' })).toBe(
      false,
    )
    expect(
      isCountableVisit({
        method: 'GET',
        userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      }),
    ).toBe(false)
    expect(isCountableVisit({ method: 'GET', userAgent: 'facebookexternalhit/1.1' })).toBe(false)
    expect(isCountableVisit({ method: 'GET', userAgent: 'curl/8.4.0' })).toBe(false)
    expect(isCountableVisit({ method: 'GET', userAgent: '' })).toBe(false)
    expect(isCountableVisit({ method: 'GET' })).toBe(false)
  })
})

describe('ACQ-01C resolution decisions', () => {
  const now = new Date('2026-12-16T12:00:00.000Z')
  const base = {
    id: 'link-1',
    key: 'trk_abcdefghjkmnpqrstuvw',
    targetPath: '/articles/welcome',
    channel: 'instagram-bio',
    status: 'active',
    expiresAt: null,
    visitCount: 3,
    campaignKey: null,
  }

  it('redirects an active link to its stored, tagged target', () => {
    expect(decideTrackedLinkResolution(base, now)).toEqual({
      action: 'redirect',
      location:
        '/articles/welcome?utm_campaign=trk_abcdefghjkmnpqrstuvw&utm_source=instagram-bio&utm_medium=link&utm_content=trk_abcdefghjkmnpqrstuvw',
    })
  })

  it('attributes to the campaign key when the link belongs to a campaign', () => {
    const decision = decideTrackedLinkResolution(
      { ...base, campaignKey: 'acq_abcdefghjkmnpqrstuvw' },
      now,
    )
    expect(decision.action).toBe('redirect')
    if (decision.action === 'redirect') {
      expect(decision.location).toContain('utm_campaign=acq_abcdefghjkmnpqrstuvw')
    }
  })

  it('fails closed for revoked, retired, expired and unknown links', () => {
    expect(decideTrackedLinkResolution({ ...base, status: 'revoked' }, now)).toEqual({
      action: 'gone',
      reason: 'revoked',
    })
    expect(decideTrackedLinkResolution({ ...base, status: 'retired' }, now)).toEqual({
      action: 'gone',
      reason: 'retired',
    })
    expect(
      decideTrackedLinkResolution({ ...base, expiresAt: '2026-12-16T11:59:59.000Z' }, now),
    ).toEqual({ action: 'gone', reason: 'expired' })
    expect(decideTrackedLinkResolution(null, now)).toEqual({ action: 'not-found' })
  })

  it('fails closed when the stored target stopped validating', () => {
    expect(
      decideTrackedLinkResolution({ ...base, targetPath: 'https://evil.example' }, now),
    ).toEqual({ action: 'not-found' })
  })
})

describe('ACQ-01C hub tiles', () => {
  const now = new Date('2026-12-16T12:00:00.000Z')
  const tile = (overrides: Partial<HubTileRow>): HubTileRow => ({
    id: 't1',
    label: 'Tile',
    kind: 'page',
    targetPath: '/ok',
    externalUrl: null,
    campaignId: null,
    pinned: false,
    sortOrder: 0,
    startsAt: null,
    expiresAt: null,
    ...overrides,
  })

  it('orders pinned first, then by sort order', () => {
    const tiles = visibleHubTiles(
      [
        tile({ id: 'a', label: 'A', sortOrder: 2 }),
        tile({ id: 'b', label: 'B', sortOrder: 1 }),
        tile({ id: 'c', label: 'C', pinned: true, sortOrder: 5 }),
        tile({ id: 'd', label: 'D', pinned: true, sortOrder: 3 }),
      ],
      now,
    )
    expect(tiles.map((t) => t.id)).toEqual(['d', 'c', 'b', 'a'])
  })

  it('hides tiles outside their window', () => {
    const tiles = visibleHubTiles(
      [
        tile({ id: 'future', startsAt: '2026-12-17T00:00:00.000Z' }),
        tile({ id: 'past', expiresAt: '2026-12-16T00:00:00.000Z' }),
        tile({ id: 'live', startsAt: '2026-12-15T00:00:00.000Z' }),
      ],
      now,
    )
    expect(tiles.map((t) => t.id)).toEqual(['live'])
  })

  it('drops unsafe internal targets and keeps external tiles as plain external links', () => {
    const tiles = visibleHubTiles(
      [
        tile({ id: 'unsafe', targetPath: '//evil.example' }),
        tile({ id: 'ext', kind: 'external', externalUrl: 'https://example.com/page' }),
        tile({ id: 'badext', kind: 'external', externalUrl: 'javascript:alert(1)' }),
        tile({ id: 'good', targetPath: '/articles/x' }),
      ],
      now,
    )
    expect(tiles.map((t) => t.id)).toEqual(['ext', 'good'])
    expect(tiles[0]).toMatchObject({ external: true, href: 'https://example.com/page' })
    expect(tiles[1]).toMatchObject({ external: false, href: '/articles/x' })
  })
})

describe('ACQ-01C landing presets', () => {
  it('ships the six charter presets', () => {
    expect(LANDING_PRESETS.map((preset) => preset.id)).toEqual([
      'episode-discussion',
      'article-join',
      'event-registration',
      'membership-invitation',
      'newsletter-signup',
      'product-showcase',
    ])
    expect(landingPresetById('nope')).toBeNull()
  })

  it('builds layouts the page builder validator accepts, as drafts', () => {
    for (const preset of LANDING_PRESETS) {
      const layout = buildLandingPresetLayout(preset, {
        siteId: 'site-1',
        path: '/visit',
        title: 'Visit us',
      })
      const { errors } = validateLayout(layout)
      const fatal = errors.filter((error) => !error.startsWith('Unavailable component preserved:'))
      expect(fatal, preset.id).toEqual([])
      expect(layout.status).toBe('draft')
      expect(layout.path).toBe('/visit')
    }
  })
})
