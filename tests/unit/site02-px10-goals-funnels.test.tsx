/**
 * SITE-02 PX-10 — goals and funnel analytics.
 *
 * The §8 PX-10 acceptance demonstrations as fixtures: the missing
 * conversion event streams (overlay open/close from the PX-06
 * runtime, product clicks from the PX-08 carousel) flow through the
 * one consent-gated telemetry path; goal definitions over the
 * existing analytics-goals store are validated at write time and
 * parsed honestly at read time; and the funnel computation proves
 * ordered steps, accurate denominators, dedupe, unlinked-event
 * honesty and the canonical rule — a browser observation never
 * closes a funnel, only a verified canonical record does. The
 * database-backed loader and the collect route's consent gating are
 * proven by the PX-10 integration suite; browser journeys are NOT
 * RUN (no harness) per the RESULT. See
 * docs/v1/site/evidence/SITE-02-PX-10/RESULT.md.
 */
// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  ANALYTICS_BEACON_EVENT,
  emitAnalyticsBeacon,
  isBeaconDetail,
} from '@/modules/analytics/beacon'
import { ConsentManager } from '@/modules/analytics/ConsentManager'
import { normalizeEvent, type FirstPartyEvent } from '@/modules/analytics/contracts'
import { computeGoalFunnel, type FunnelEventRow } from '@/modules/analytics/funnels'
import {
  GOAL_PRESETS,
  parseGoalDefinition,
  parseGoalSteps,
  validateGoalEventTypes,
  type GoalDefinition,
} from '@/modules/analytics/goals'
import { installInteractionRuntime } from '@/modules/presentation/InteractionRuntime'
import { renderLayout, type LayoutBlock, type PageLayout } from '@/modules/public/page-builder'

const navigation = vi.hoisted(() => ({ pathname: '/' as string }))
vi.mock('next/navigation', () => ({ usePathname: () => navigation.pathname }))
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const commonProps = {
  alignment: 'left',
  spacing: 'normal',
  width: 'standard',
  background: 'canvas',
  emphasis: 'normal',
}
const block = (
  component: string,
  props: Record<string, unknown> = {},
  id = 'b-1',
  extra: Partial<LayoutBlock> = {},
): LayoutBlock =>
  ({
    id,
    component,
    componentVersion: 1,
    props: { title: 'Sample heading', ...commonProps, variant: 'default', ...props },
    ...extra,
  }) as LayoutBlock
const layout = (blocks: LayoutBlock[]): PageLayout => ({
  version: 1,
  id: 'px10-layout',
  siteId: 'site-a',
  path: '/px10',
  status: 'draft',
  themeId: 'neutral-starter',
  surface: 'page',
  slot: 'main',
  blocks,
  unknownBlocks: [],
  revision: 1,
})
const byBlockId = (id: string): HTMLElement => {
  const element = document.querySelector(`[data-block-id="${id}"]`)
  if (!element) throw new Error(`no wrapper for ${id}`)
  return element as HTMLElement
}

const roots: Root[] = []
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount())
  document.body.innerHTML = ''
  window.sessionStorage.clear()
  window.localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('PX-10 — event vocabulary and the beacon bridge', () => {
  const baseEvent: FirstPartyEvent = {
    id: 'e-1',
    eventType: 'overlay_open',
    occurredAt: '2026-12-11T10:00:00.000Z',
    receivedAt: '2026-12-11T10:00:00.000Z',
    identity: { anonymousId: 'subject-1' },
    context: { siteId: 'site-a', contentId: 'popup-1' },
    consentBasis: 'analytics-consent',
    schemaVersion: 1,
    trusted: false,
    dedupeKey: '',
  }
  it('accepts the new observation types through the one normalizer', () => {
    for (const eventType of ['overlay_open', 'overlay_close', 'product_click'] as const) {
      const normalized = normalizeEvent({ ...baseEvent, eventType })
      expect(normalized?.eventType).toBe(eventType)
      expect(normalized?.dedupeKey).toBe('site-a:event:e-1:' + eventType)
    }
  })
  it('still refuses an unknown event type', () => {
    expect(() => normalizeEvent({ ...baseEvent, eventType: 'overlay_explode' as never })).toThrow(
      'Unknown event type.',
    )
  })
  it('validates beacon details strictly', () => {
    expect(isBeaconDetail({ eventType: 'overlay_open', contentId: 'popup-1' })).toBe(true)
    expect(isBeaconDetail({ eventType: 'page_view' })).toBe(false)
    expect(isBeaconDetail({ eventType: 'overlay_open', contentId: 'bad id!' })).toBe(false)
    expect(isBeaconDetail(null)).toBe(false)
    expect(isBeaconDetail('overlay_open')).toBe(false)
  })
})

describe('PX-10 — overlay events from the runtime', () => {
  const popupLayout = (frequency: string, trigger: string) => [
    block('publisher.hero', { title: 'Hero' }, 'hero-1', {
      interactions: [{ trigger: trigger as never, action: 'open-overlay', target: 'popup-1' }],
    }),
    block(
      'publisher.popup',
      {
        title: 'Get the guide',
        frequency,
        children: [block('publisher.rich-content', { body: 'Popup body' }, 'pop-child')],
      },
      'popup-1',
    ),
  ]
  const beacons: unknown[] = []
  window.addEventListener(ANALYTICS_BEACON_EVENT, (event) =>
    beacons.push((event as CustomEvent<unknown>).detail),
  )
  const mountRuntime = (blocks: LayoutBlock[]) => {
    beacons.length = 0
    document.body.innerHTML = renderToStaticMarkup(renderLayout(layout(blocks), 'all'))
    installInteractionRuntime()
  }

  it('emits overlay_open on a real open and overlay_close on a real close, keyed by block id', () => {
    mountRuntime(popupLayout('session', 'click'))
    byBlockId('hero-1').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(beacons).toEqual([{ eventType: 'overlay_open', contentId: 'popup-1' }])
    const close = byBlockId('popup-1').querySelector('[data-overlay-close]') as HTMLButtonElement
    close.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(beacons).toEqual([
      { eventType: 'overlay_open', contentId: 'popup-1' },
      { eventType: 'overlay_close', contentId: 'popup-1' },
    ])
  })

  it('emits nothing for a cap-suppressed automatic open', () => {
    mountRuntime(popupLayout('session', 'load'))
    expect(beacons).toEqual([{ eventType: 'overlay_open', contentId: 'popup-1' }])
    // Second page view in the same session: the cap suppresses the
    // open, and a suppressed open must record no open.
    document.body.innerHTML = ''
    beacons.length = 0
    document.body.innerHTML = renderToStaticMarkup(
      renderLayout(layout(popupLayout('session', 'load')), 'all'),
    )
    installInteractionRuntime()
    expect(byBlockId('popup-1').classList.contains('rg-overlay-open')).toBe(false)
    expect(beacons).toEqual([])
  })
})

describe('PX-10 — goal definition contract', () => {
  it('parses string steps and targeted steps', () => {
    const { steps, reasons } = parseGoalSteps([
      'page_view',
      { eventType: 'overlay_open', contentId: 'popup-1' },
      'form_submit',
    ])
    expect(reasons).toEqual([])
    expect(steps).toEqual([
      { eventType: 'page_view' },
      { eventType: 'overlay_open', contentId: 'popup-1' },
      { eventType: 'form_submit' },
    ])
  })
  it('refuses unknown types, single steps and malformed targets with reasons', () => {
    expect(validateGoalEventTypes(['page_view', 'teleport'])).toContain('unknown event type')
    expect(validateGoalEventTypes(['page_view'])).toContain('at least 2 steps')
    expect(validateGoalEventTypes('page_view')).toContain('ordered array')
    expect(
      validateGoalEventTypes(['page_view', { eventType: 'overlay_open', contentId: 'bad id!' }]),
    ).toContain('contentId')
    expect(validateGoalEventTypes(['page_view', 'form_submit'])).toBe(true)
  })
  it('parses a stored row and reports an invalid row instead of zeroing it', () => {
    const ok = parseGoalDefinition({
      key: 'lead',
      name: 'Lead',
      eventTypes: ['page_view', 'form_submit'],
      definition: 'View then submit.',
      enabled: true,
    })
    expect(ok.ok).toBe(true)
    const bad = parseGoalDefinition({ key: 'broken', name: 'Broken', eventTypes: ['nope'] })
    expect(bad.ok).toBe(false)
    if (!bad.ok) {
      expect(bad.key).toBe('broken')
      expect(bad.reasons.join(' ')).toContain('unknown event type')
    }
  })
  it('ships presets that satisfy their own contract', () => {
    for (const preset of GOAL_PRESETS)
      expect(validateGoalEventTypes(preset.steps.map((step) => ({ ...step })))).toBe(true)
    expect(GOAL_PRESETS.map((preset) => preset.key)).toEqual([
      'overlay-to-lead',
      'product-purchase',
      'direct-lead',
    ])
  })
})

describe('PX-10 — funnel computation', () => {
  const goal: GoalDefinition = {
    key: 'overlay-to-lead',
    name: 'Overlay to lead',
    steps: [
      { eventType: 'page_view' },
      { eventType: 'overlay_open' },
      { eventType: 'form_submit' },
    ],
    definition: '',
    enabled: true,
  }
  const row = (
    eventType: string,
    subject: string | null,
    occurredAt: string,
    extra: Partial<FunnelEventRow> = {},
  ): FunnelEventRow => ({
    eventType,
    occurredAt,
    anonymousHash: subject,
    trusted: false,
    context: {},
    properties: {},
    dedupeKey: `${eventType}:${subject}:${occurredAt}`,
    ...extra,
  })
  const verifiedSubmit = (subject: string, occurredAt: string, id: string): FunnelEventRow =>
    row('form_submit', subject, occurredAt, {
      trusted: true,
      context: { sourceEventId: `form-submissions:${id}` },
      properties: { canonicalOutcomeId: id },
      dedupeKey: `form:${id}`,
    })
  const verified = new Set(['form-submissions:sub-1'])

  it('walks steps in order and divides by the people who reached the previous step', () => {
    const result = computeGoalFunnel(
      goal,
      [
        // A completes the whole funnel.
        row('page_view', 'A', '2026-12-11T10:00:00Z'),
        row('overlay_open', 'A', '2026-12-11T10:01:00Z'),
        verifiedSubmit('A', '2026-12-11T10:02:00Z', 'sub-1'),
        // B opens the overlay BEFORE any page view: the open cannot
        // precede the entry step, so B stops at step 1.
        row('overlay_open', 'B', '2026-12-11T09:59:00Z'),
        row('page_view', 'B', '2026-12-11T10:00:00Z'),
        // C views and submits without the overlay: stops at step 1.
        row('page_view', 'C', '2026-12-11T10:00:00Z'),
        verifiedSubmit('C', '2026-12-11T10:03:00Z', 'sub-1'),
        // D submits with no page view at all: counts nowhere.
        verifiedSubmit('D', '2026-12-11T10:04:00Z', 'sub-1'),
      ],
      verified,
    )
    expect(result.entrants).toBe(3)
    expect(result.steps.map((step) => step.reachedSubjects)).toEqual([3, 1, 1])
    expect(result.steps[1].denominator).toBe(3)
    expect(result.steps[1].fromPreviousRate).toBe('33.3')
    expect(result.steps[2].denominator).toBe(1)
    expect(result.steps[2].fromPreviousRate).toBe('100.0')
    expect(result.completions).toBe(1)
    expect(result.completionRate).toBe('33.3')
  })

  it('never lets an unverified or untrusted form event close the funnel', () => {
    const result = computeGoalFunnel(
      goal,
      [
        row('page_view', 'A', '2026-12-11T10:00:00Z'),
        row('overlay_open', 'A', '2026-12-11T10:01:00Z'),
        // Trusted but its canonical record is not in the verified set.
        row('form_submit', 'A', '2026-12-11T10:02:00Z', {
          trusted: true,
          context: { sourceEventId: 'form-submissions:elsewhere' },
          properties: { canonicalOutcomeId: 'elsewhere' },
        }),
        row('page_view', 'B', '2026-12-11T10:00:00Z'),
        row('overlay_open', 'B', '2026-12-11T10:01:00Z'),
        // Verified source, but the event itself is not trusted.
        row('form_submit', 'B', '2026-12-11T10:02:00Z', {
          trusted: false,
          context: { sourceEventId: 'form-submissions:sub-1' },
          properties: { canonicalOutcomeId: 'sub-1' },
        }),
      ],
      verified,
    )
    expect(result.steps.map((step) => step.reachedSubjects)).toEqual([2, 2, 0])
    expect(result.completions).toBe(0)
  })

  it('dedupes replayed rows and reports unlinked events instead of attributing them', () => {
    const duplicate = row('page_view', 'A', '2026-12-11T10:00:00Z')
    const result = computeGoalFunnel(
      goal,
      [
        duplicate,
        { ...duplicate },
        row('overlay_open', null, '2026-12-11T10:01:00Z', { dedupeKey: 'unlinked-1' }),
        row('page_view', null, '2026-12-11T10:00:00Z', { dedupeKey: 'unlinked-2' }),
      ],
      verified,
    )
    expect(result.steps[0].events).toBe(1)
    expect(result.entrants).toBe(1)
    expect(result.unlinkedEvents).toBe(2)
  })

  it('narrows an overlay step by block id when the goal targets one', () => {
    const targeted: GoalDefinition = {
      ...goal,
      steps: [
        { eventType: 'page_view' },
        { eventType: 'overlay_open', contentId: 'popup-1' },
        { eventType: 'form_submit' },
      ],
    }
    const result = computeGoalFunnel(
      targeted,
      [
        row('page_view', 'A', '2026-12-11T10:00:00Z'),
        row('overlay_open', 'A', '2026-12-11T10:01:00Z', { context: { contentId: 'popup-2' } }),
        row('page_view', 'B', '2026-12-11T10:00:00Z'),
        row('overlay_open', 'B', '2026-12-11T10:01:00Z', { context: { contentId: 'popup-1' } }),
        verifiedSubmit('B', '2026-12-11T10:02:00Z', 'sub-1'),
      ],
      verified,
    )
    expect(result.steps.map((step) => step.reachedSubjects)).toEqual([2, 1, 1])
    expect(result.steps[1].contentId).toBe('popup-1')
  })
})

describe('PX-10 — ConsentManager forwards beacons and product clicks, only with consent', () => {
  const policy = {
    analyticsEnabled: true,
    consentVersion: '2026-08-31',
    respectGlobalPrivacyControl: true,
    respectDoNotTrack: true,
  }
  const choices = { necessary: true, analytics: true, personalization: false, marketing: false }
  type FetchCall = { url: string; body: Record<string, unknown> }
  const mountManager = async (granted: boolean) => {
    const calls: FetchCall[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: { body?: string }) => {
        if (init?.body) calls.push({ url, body: JSON.parse(init.body) as Record<string, unknown> })
        return {
          ok: true,
          json: async () => ({ policy, choices: granted ? choices : null, signals: {} }),
        }
      }),
    )
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)
    await act(async () => {
      root.render(createElement(ConsentManager, { siteId: 'site-a' }))
    })
    await act(async () => {
      await Promise.resolve()
    })
    return calls
  }

  it('forwards a beacon as a collect call carrying the content id', async () => {
    const calls = await mountManager(true)
    calls.length = 0
    act(() => emitAnalyticsBeacon({ eventType: 'overlay_open', contentId: 'popup-1' }))
    const forwarded = calls.filter((call) => call.body.eventType === 'overlay_open')
    expect(forwarded).toHaveLength(1)
    expect(forwarded[0].url).toBe('/api/analytics/collect')
    expect(forwarded[0].body.contentId).toBe('popup-1')
  })

  it('sends a product_click for a carousel product link, keyed by product', async () => {
    const calls = await mountManager(true)
    calls.length = 0
    const host = document.createElement('div')
    host.innerHTML = `<section data-component="commerce.product-carousel">
      <article data-product-id="prod-9"><p><a href="/products/widget">Widget</a></p></article>
    </section>`
    document.body.appendChild(host)
    const anchor = host.querySelector('a') as HTMLAnchorElement
    await act(async () => {
      anchor.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    const clicks = calls.filter((call) => call.body.eventType === 'product_click')
    expect(clicks).toHaveLength(1)
    expect(clicks[0].body.contentId).toBe('prod-9')
  })

  it('forwards nothing without recorded consent', async () => {
    const calls = await mountManager(false)
    calls.length = 0
    act(() => emitAnalyticsBeacon({ eventType: 'overlay_open', contentId: 'popup-1' }))
    expect(calls.filter((call) => call.url === '/api/analytics/collect')).toEqual([])
  })
})
