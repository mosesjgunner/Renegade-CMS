/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SITE-03 CX-03 — launch control center.
 *
 * The join over existing engines, proven at the level this suite can
 * run it: the gate arithmetic (pure), and the preflight + report +
 * acknowledge flow against an in-memory Payload stand-in whose
 * collections behave like the real ones for the queries the service
 * makes. The seeded-blocker acceptance against a real database lives
 * in tests/integration/site03-cx03-launch-center.integration.test.ts.
 */
import { describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import {
  computeLaunchState,
  isBlockingFinding,
  type LaunchFindingView,
} from '../../src/modules/site-health/contracts'
import {
  acknowledgeLaunchFinding,
  buildLaunchReport,
  runLaunchPreflight,
} from '../../src/modules/site-health/service'
import { exampleContentChecksum } from '../../src/modules/starters/provenance'
import { snapshotLayout } from '../../src/modules/presentation/snapshots'

type Doc = Record<string, any>

const matches = (doc: Doc, where: any): boolean => {
  if (!where) return true
  if (Array.isArray(where.and)) return where.and.every((clause: any) => matches(doc, clause))
  if (Array.isArray(where.or)) return where.or.some((clause: any) => matches(doc, clause))
  return Object.entries(where).every(([field, condition]) => {
    const value = doc[field]
    const cond = condition as Record<string, unknown>
    if ('equals' in cond) return String(value ?? '') === String(cond.equals ?? '')
    if ('in' in cond)
      return (cond.in as unknown[]).some((candidate) => String(candidate) === String(value ?? ''))
    if ('greater_than' in cond) return String(value ?? '') > String(cond.greater_than)
    return true
  })
}

function fakePayload(stores: Record<string, Doc[]>, options?: { exposedDraftIds?: string[] }) {
  const collections: Record<string, unknown> = {}
  for (const slug of Object.keys(stores)) collections[slug] = {}
  let sequence = 0
  const payload = {
    collections,
    find: async ({ collection, where, limit, overrideAccess }: any) => {
      let docs = (stores[collection] ?? []).filter((doc) => matches(doc, where))
      // The staging-exposure tripwire reads WITHOUT overrideAccess:
      // the stand-in then behaves like the real access control — only
      // the test's declared "exposed" drafts leak.
      if (collection === 'page-layouts' && overrideAccess !== true)
        docs = docs.filter((doc) => (options?.exposedDraftIds ?? []).includes(String(doc.id)))
      const sliced = typeof limit === 'number' && limit > 0 ? docs.slice(0, limit) : docs
      return { docs: sliced, totalDocs: docs.length }
    },
    findByID: async ({ collection, id }: any) => {
      const doc = (stores[collection] ?? []).find((entry) => String(entry.id) === String(id))
      if (!doc) throw new Error('not found')
      return doc
    },
    create: async ({ collection, data }: any) => {
      const doc = { id: `new-${++sequence}`, ...data }
      ;(stores[collection] ??= []).push(doc)
      return doc
    },
    update: async ({ collection, id, data }: any) => {
      const doc = (stores[collection] ?? []).find((entry) => String(entry.id) === String(id))
      if (!doc) throw new Error('not found')
      Object.assign(doc, data)
      return doc
    },
    findGlobal: async () => ({}),
  }
  return payload as unknown as Payload
}

const SITE = 'site-1'
const heroBlock = {
  id: 'block-hero',
  component: 'publisher.hero',
  componentVersion: 1,
  props: { heading: 'Welcome to the demo bakery' },
}
const formBlock = (formId: string) => ({
  id: 'block-form',
  component: 'publisher.form',
  componentVersion: 1,
  props: { form: { id: formId, siteId: SITE, label: 'Contact form' } },
})

function publishedLayout(overrides: Doc): Doc {
  const base: Doc = {
    id: 'layout-home',
    site: SITE,
    name: 'Home',
    path: '/',
    status: 'published',
    surface: 'page',
    slot: 'main',
    themeId: 'neutral-starter',
    layoutVersion: 1,
    revision: 1,
    publishedRevision: 1,
    blocks: [heroBlock],
    unknownBlocks: [],
    revisionHistory: [],
    ...overrides,
  }
  base.publishedPresentation = snapshotLayout(base as never)
  return base
}

function validSchemaDoc(formId: string): Doc {
  return {
    id: 'schema-1',
    site: SITE,
    form: formId,
    version: 1,
    state: 'published',
    locale: 'en',
    consentText: 'I agree to be contacted about my enquiry.',
    consentRevision: '2026.1',
    schema: {
      fields: [
        { key: 'name', type: 'text', label: 'Your name', required: true },
        { key: 'email', type: 'email', label: 'Email', required: true },
        { key: 'consent', type: 'checkbox', label: 'Consent', required: true },
      ],
    },
  }
}

function seededStores() {
  const pristineBody = { root: { children: [] } }
  const stores: Record<string, Doc[]> = {
    sites: [{ id: SITE, name: 'Demo Bakery' }],
    'page-layouts': [
      publishedLayout({ blocks: [heroBlock, formBlock('form-1')] }),
      {
        id: 'layout-draft',
        site: SITE,
        name: 'Secret page',
        path: '/secret',
        status: 'draft',
        surface: 'page',
        slot: 'main',
        themeId: 'neutral-starter',
        layoutVersion: 1,
        revision: 1,
        blocks: [],
        unknownBlocks: [],
        revisionHistory: [],
      },
    ],
    content: [
      {
        id: 'content-1',
        site: SITE,
        title: 'Our story (example)',
        summary: 'Example summary',
        status: 'published',
        body: pristineBody,
        canonicalPath: '/our-story',
        importSourceSystem: 'starter:bakery',
        importSourceChecksum: exampleContentChecksum({
          title: 'Our story (example)',
          summary: 'Example summary',
          status: 'published',
          body: pristineBody,
        }),
      },
    ],
    'form-definitions': [
      {
        id: 'form-1',
        site: SITE,
        name: 'Contact us',
        publicPath: '/forms/contact',
        visibility: 'public',
        activeSchema: 'schema-1',
        actions: [],
        retentionMode: 'standard',
        settings: {},
      },
    ],
    'form-schemas': [validSchemaDoc('form-1')],
    'quality-scans': [],
    'quality-issues': [],
    'quality-waivers': [],
    'form-submissions': [],
    'execution-events': [],
  }
  return stores
}

const finding = (partial: Partial<LaunchFindingView>): LaunchFindingView => ({
  id: 'x',
  source: 'launch-preflight',
  severity: 'warning',
  status: 'open',
  message: 'm',
  uncertain: false,
  ...partial,
})

describe('SITE-03 CX-03 — the launch gate (pure)', () => {
  it('blocks on an open publication_blocking finding', () => {
    const gate = computeLaunchState({
      findings: [finding({ severity: 'publication_blocking', status: 'open' })],
      checks: [],
    })
    expect(gate.state).toBe('blocked')
    expect(gate.blocking).toBe(1)
  })

  it('still blocks when a blocking finding was ignored elsewhere — acknowledgement cannot clear a blocker', () => {
    const ignored = finding({ severity: 'publication_blocking', status: 'ignored' })
    expect(isBlockingFinding(ignored)).toBe(true)
    expect(computeLaunchState({ findings: [ignored], checks: [] }).state).toBe('blocked')
  })

  it('a resolved blocker clears; open advisories and failing checks give attention, not blocked', () => {
    expect(
      computeLaunchState({
        findings: [finding({ severity: 'publication_blocking', status: 'resolved' })],
        checks: [],
      }).state,
    ).toBe('ready')
    expect(
      computeLaunchState({
        findings: [finding({ severity: 'warning', status: 'open' })],
        checks: [],
      }).state,
    ).toBe('attention')
    expect(
      computeLaunchState({
        findings: [finding({ severity: 'warning', status: 'ignored' })],
        checks: [{ state: 'pass' }],
      }).state,
    ).toBe('ready')
    expect(computeLaunchState({ findings: [], checks: [{ state: 'attention' }] }).state).toBe(
      'attention',
    )
  })
})

describe('SITE-03 CX-03 — preflight, report, acknowledge (in-memory store)', () => {
  it('detects the seeded blockers, gates the launch, and refuses to acknowledge a blocker away', async () => {
    const stores = seededStores()
    const payload = fakePayload(stores)

    const summary = await runLaunchPreflight(payload, { siteId: SITE })
    expect(summary.findings).toBe(2)

    const issues = stores['quality-issues']
    const locations = issues.map((issue) => (issue.remediation as Doc).location).sort()
    expect(locations).toEqual(['content:content-1', 'form:form-1'])
    expect(issues.every((issue) => issue.severity === 'publication_blocking')).toBe(true)
    expect(issues.every((issue) => issue.status === 'open')).toBe(true)
    // Every finding carries a repair link to the owning surface.
    expect(issues.every((issue) => typeof issue.repairUrl === 'string' && issue.repairUrl)).toBe(
      true,
    )

    const report = await buildLaunchReport(payload, { siteId: SITE })
    expect(report.state).toBe('blocked')
    expect(report.counts.blocking).toBe(2)
    expect(report.mode).toBe('live')
    expect(report.forms).toHaveLength(1)
    expect(report.forms[0].intakeConfigured).toBe(false)
    expect(report.forms[0].referencedBy).toEqual(['/'])
    expect(report.lastPreflightAt).not.toBeNull()

    // The blocker cannot be ignored or waived away through the surface.
    const blocker = issues[0]
    await expect(
      acknowledgeLaunchFinding(payload, {
        issueId: String(blocker.id),
        actorId: 'user-1',
        actorRole: 'owner',
        mode: 'ignore',
        reason: 'I know better.',
      }),
    ).rejects.toThrow()
    await expect(
      acknowledgeLaunchFinding(payload, {
        issueId: String(blocker.id),
        actorId: 'user-1',
        actorRole: 'owner',
        mode: 'waive',
        reason: 'Ship it anyway.',
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      }),
    ).rejects.toThrow()
    expect(stores['quality-issues'][0].status).toBe('open')
  })

  it('acknowledges advisories with a recorded reason and lets fixes resolve blockers on re-run', async () => {
    const stores = seededStores()
    const payload = fakePayload(stores)
    await runLaunchPreflight(payload, { siteId: SITE })

    // An advisory from another engine (content quality scan).
    stores['quality-issues'].push({
      id: 'issue-advisory',
      site: SITE,
      scan: 'scan-x',
      dedupeKey: 'advisory-1',
      targetType: 'document',
      targetId: 'doc-9',
      severity: 'warning',
      status: 'open',
      category: 'editorial',
      message: 'Public metadata is missing a title or description.',
      remediation: { text: 'Add a concise public title and description.' },
      firstSeenAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
    })
    let report = await buildLaunchReport(payload, { siteId: SITE })
    expect(report.counts.advisoriesOpen).toBe(1)

    await acknowledgeLaunchFinding(payload, {
      issueId: 'issue-advisory',
      actorId: 'user-1',
      actorRole: 'owner',
      mode: 'ignore',
      reason: 'The description is set by the theme for this series.',
    })
    report = await buildLaunchReport(payload, { siteId: SITE })
    expect(report.counts.advisoriesOpen).toBe(0)
    expect(report.acknowledged).toHaveLength(1)
    expect(report.acknowledged[0].ignoredReason).toContain('set by the theme')

    // Fix the two blockers: give the form an intake action and edit
    // the starter content so it no longer matches its install checksum.
    stores['form-definitions'][0].actions = [{ type: 'create-contact', emailField: 'email' }]
    stores['content'][0].title = 'Our story, in our own words'
    const rerun = await runLaunchPreflight(payload, { siteId: SITE })
    expect(rerun.findings).toBe(0)
    expect(rerun.resolved).toBe(2)
    report = await buildLaunchReport(payload, { siteId: SITE })
    expect(report.counts.blocking).toBe(0)
    expect(report.findings.filter((view) => view.severity === 'publication_blocking')).toHaveLength(
      0,
    )
  })

  it('trips the staging-exposure wire when a draft is anonymously readable', async () => {
    const stores = seededStores()
    stores['form-definitions'][0].actions = [{ type: 'create-task', title: 'Follow up' }]
    stores['content'] = []
    const payload = fakePayload(stores, { exposedDraftIds: ['layout-draft'] })
    const summary = await runLaunchPreflight(payload, { siteId: SITE })
    expect(summary.findings).toBe(1)
    const issue = stores['quality-issues'][0]
    expect((issue.remediation as Doc).location).toBe('layout:layout-draft')
    expect(issue.message).toContain('can be read by anonymous visitors')
  })

  it('flags a pristine starter layout and a missing homepage', async () => {
    const stores = seededStores()
    stores['form-definitions'] = []
    stores['form-schemas'] = []
    stores['content'] = []
    const layout = publishedLayout({
      id: 'layout-starter',
      path: '/about',
      blocks: [heroBlock],
      revisionHistory: [
        { revision: 1, action: 'starter-install', blocks: [heroBlock], savedAt: '2026-01-01' },
      ],
    })
    stores['page-layouts'] = [layout]
    const payload = fakePayload(stores)
    const summary = await runLaunchPreflight(payload, { siteId: SITE })
    const locations = stores['quality-issues']
      .map((issue) => (issue.remediation as Doc).location)
      .sort()
    expect(locations).toEqual(['layout:layout-starter', 'site:home'])
    expect(summary.findings).toBe(2)
    const homepage = stores['quality-issues'].find(
      (issue) => (issue.remediation as Doc).location === 'site:home',
    )
    expect(homepage?.severity).toBe('warning')
  })
})
