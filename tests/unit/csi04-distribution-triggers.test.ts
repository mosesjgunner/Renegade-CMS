/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * CSI-04 — automation trigger wiring for social distribution.
 *
 * Proven at the service level over an in-memory Payload fake:
 *
 * - a distribution rule is an automation definition under the
 *   audience executor's own discipline (active, and approved
 *   unless approval is waived); anything else is not a rule;
 * - `published-content`: with no rule, a publish enqueues nothing
 *   (charter §4 default OFF); with a matching active + approved
 *   rule, the article enqueues as a draft at requiresReview —
 *   never approved; a rule naming another source does not fire;
 * - `community-event`: an announcement fires only when a rule
 *   names its event or source type;
 * - the operator surface (`automationSourceStatus`) reports both
 *   trigger types as connected through the same
 *   not-active / approval-required ladder, and a definition
 *   naming neither a source nor an event stays not-connected.
 */
import { describe, expect, it } from 'vitest'

import { automationSourceStatus } from '../../src/modules/audience/automation-sources'
import {
  COMMUNITY_ANNOUNCEMENT_EVENT,
  distributionRuleFromDefinition,
  runCommunityEventTrigger,
  runPublishedContentTrigger,
  storeWithReq,
} from '../../src/modules/social/distribution-triggers'

const matches = (doc: any, where: any): boolean => {
  if (!where) return true
  if (where.and) return where.and.every((cond: any) => matches(doc, cond))
  return Object.entries(where).every(([field, cond]: [string, any]) => {
    const value = doc[field]
    const id = value && typeof value === 'object' ? String(value.id) : String(value ?? '')
    if (cond?.equals !== undefined) return id === String(cond.equals)
    return true
  })
}

function fakeStore(seed: Record<string, any[]>) {
  const pools: Record<string, any[]> = structuredClone(seed)
  let seq = 0
  return {
    pools,
    find: async (args: any) => ({
      docs: (pools[args.collection] ?? []).filter((doc) => matches(doc, args.where)),
    }),
    findByID: async (args: any) =>
      (pools[args.collection] ?? []).find((doc) => String(doc.id) === String(args.id)) ?? null,
    create: async (args: any) => {
      const doc = { id: `created-${++seq}`, ...args.data }
      ;(pools[args.collection] ||= []).push(doc)
      return doc
    },
    update: async (args: any) => ({ id: args.id, ...args.data }),
  }
}

const article = {
  id: 'article-1',
  site: 'site-a',
  title: 'Launch Notes',
  summary: 'What shipped.',
  slug: 'launch-notes',
  canonicalUrl: '/articles/launch-notes',
  visibility: 'public',
  moderationState: 'clear',
  status: 'published',
  currentRevisionSequence: 1,
  authors: [{ author: 'author-1' }],
}

const announcementDiscussion = {
  id: 'disc-1',
  site: 'site-a',
  kind: 'thread',
  title: 'Club night moved to Friday',
  canonicalPath: '/forums/general/club-night',
  announcement: true,
  visibility: 'public',
  moderationState: 'clear',
  status: 'published',
  retentionMode: 'standard',
  owner: 'member-1',
}

const announcementPost = {
  id: 'post-1',
  discussion: 'disc-1',
  displayOrder: 0,
  body: 'Club night moves to Friday this week.',
  status: 'published',
  moderationState: 'clear',
  visibility: 'public',
  attachments: [],
}

const rule = (overrides: Record<string, any> = {}) => ({
  id: 'def-1',
  site: 'site-a',
  status: 'active',
  requiresApproval: true,
  approvedAt: '2026-12-01T00:00:00.000Z',
  trigger: { type: 'published-content', sourceType: 'article' },
  actions: [{ type: 'notify' }],
  ...overrides,
})

const seed = (definitions: any[] = []) => ({
  content: [article],
  discussions: [announcementDiscussion],
  'discussion-posts': [announcementPost],
  'automation-definitions': definitions,
  'social-accounts': [{ id: 'acct-bsky', site: 'site-a', network: 'bluesky' }],
  'social-drafts': [],
  'social-network-variants': [],
})

describe('CSI-04 distribution rule discipline', () => {
  it('parses only active, approved definitions of the two wired trigger types', () => {
    expect(distributionRuleFromDefinition(rule())).toMatchObject({
      definitionId: 'def-1',
      triggerType: 'published-content',
      sourceType: 'article',
    })
    expect(distributionRuleFromDefinition(rule({ status: 'draft' }))).toBeNull()
    expect(distributionRuleFromDefinition(rule({ approvedAt: null }))).toBeNull()
    expect(
      distributionRuleFromDefinition(rule({ requiresApproval: false, approvedAt: null })),
    ).not.toBeNull()
    expect(
      distributionRuleFromDefinition(rule({ trigger: { type: 'form-action', formId: 'f-1' } })),
    ).toBeNull()
    expect(
      distributionRuleFromDefinition(rule({ trigger: { type: 'confirmed-subscription' } })),
    ).toBeNull()
  })
})

describe('CSI-04 published-content trigger', () => {
  it('does nothing without a rule (default external distribution is OFF)', async () => {
    const store = fakeStore(seed())
    const outcome = await runPublishedContentTrigger(store as never, {
      siteId: 'site-a',
      sourceId: 'article-1',
    })
    expect(outcome.rule).toBeNull()
    expect(store.pools['social-drafts']).toHaveLength(0)
  })

  it('enqueues a review-gated draft under an active, approved rule', async () => {
    const store = fakeStore(seed([rule()]))
    const outcome = await runPublishedContentTrigger(store as never, {
      siteId: 'site-a',
      sourceId: 'article-1',
    })
    expect(outcome.rule?.definitionId).toBe('def-1')
    expect(outcome.result?.enqueued).toBe(true)
    const drafts = store.pools['social-drafts']
    expect(drafts).toHaveLength(1)
    expect(drafts[0]).toMatchObject({ status: 'draft', requiresReview: true })
    expect(store.pools['social-network-variants']).toHaveLength(1)

    // Replay converges: the same publish fires the same intent.
    const replay = await runPublishedContentTrigger(store as never, {
      siteId: 'site-a',
      sourceId: 'article-1',
    })
    expect(replay.result?.enqueued).toBe(true)
    if (replay.result?.enqueued) expect(replay.result.created).toBe(false)
    expect(store.pools['social-drafts']).toHaveLength(1)
  })

  it('does not fire for a rule naming another source, an unapproved rule, or another site', async () => {
    const otherSource = fakeStore(
      seed([
        rule({ trigger: { type: 'published-content', sourceType: 'community-announcement' } }),
      ]),
    )
    expect(
      (
        await runPublishedContentTrigger(otherSource as never, {
          siteId: 'site-a',
          sourceId: 'article-1',
        })
      ).rule,
    ).toBeNull()

    const unapproved = fakeStore(seed([rule({ approvedAt: null })]))
    expect(
      (
        await runPublishedContentTrigger(unapproved as never, {
          siteId: 'site-a',
          sourceId: 'article-1',
        })
      ).rule,
    ).toBeNull()

    const paused = fakeStore(seed([rule({ status: 'paused' })]))
    expect(
      (
        await runPublishedContentTrigger(paused as never, {
          siteId: 'site-a',
          sourceId: 'article-1',
        })
      ).rule,
    ).toBeNull()

    const otherSite = fakeStore(seed([rule({ site: 'site-b' })]))
    expect(
      (
        await runPublishedContentTrigger(otherSite as never, {
          siteId: 'site-a',
          sourceId: 'article-1',
        })
      ).rule,
    ).toBeNull()
  })
})

describe('CSI-04 community-event trigger', () => {
  it('enqueues an announcement only when a rule names its event or source type', async () => {
    const byEvent = fakeStore(
      seed([rule({ trigger: { type: 'community-event', event: COMMUNITY_ANNOUNCEMENT_EVENT } })]),
    )
    const outcome = await runCommunityEventTrigger(byEvent as never, {
      siteId: 'site-a',
      event: COMMUNITY_ANNOUNCEMENT_EVENT,
      sourceType: 'community-announcement',
      sourceId: 'disc-1',
    })
    expect(outcome.result?.enqueued).toBe(true)
    expect(byEvent.pools['social-drafts']).toHaveLength(1)
    expect(byEvent.pools['social-drafts'][0]).toMatchObject({
      status: 'draft',
      requiresReview: true,
    })

    const bySource = fakeStore(
      seed([rule({ trigger: { type: 'community-event', sourceType: 'community-announcement' } })]),
    )
    const bySourceOutcome = await runCommunityEventTrigger(bySource as never, {
      siteId: 'site-a',
      event: COMMUNITY_ANNOUNCEMENT_EVENT,
      sourceType: 'community-announcement',
      sourceId: 'disc-1',
    })
    expect(bySourceOutcome.result?.enqueued).toBe(true)

    const bare = fakeStore(seed([rule({ trigger: { type: 'community-event' } })]))
    const bareOutcome = await runCommunityEventTrigger(bare as never, {
      siteId: 'site-a',
      event: COMMUNITY_ANNOUNCEMENT_EVENT,
      sourceType: 'community-announcement',
      sourceId: 'disc-1',
    })
    expect(bareOutcome.rule).toBeNull()
    expect(bare.pools['social-drafts']).toHaveLength(0)
  })

  it('reports an ineligible source as an outcome error, never a throw', async () => {
    const store = fakeStore(
      seed([rule({ trigger: { type: 'community-event', event: COMMUNITY_ANNOUNCEMENT_EVENT } })]),
    )
    store.pools.discussions[0].visibility = 'members'
    const outcome = await runCommunityEventTrigger(store as never, {
      siteId: 'site-a',
      event: COMMUNITY_ANNOUNCEMENT_EVENT,
      sourceType: 'community-announcement',
      sourceId: 'disc-1',
    })
    expect(outcome.rule).not.toBeNull()
    expect(outcome.error).toContain('source-not-public:members')
    expect(store.pools['social-drafts']).toHaveLength(0)
  })
})

describe('CSI-04 request-bound store', () => {
  it('injects the request into every store call, and is identity without one', async () => {
    const seen: any[] = []
    const base: any = {
      find: async (args: any) => {
        seen.push(args)
        return { docs: [] }
      },
      findByID: async (args: any) => {
        seen.push(args)
        return null
      },
      create: async (args: any) => {
        seen.push(args)
        return {}
      },
      update: async (args: any) => {
        seen.push(args)
        return {}
      },
    }
    expect(storeWithReq(base)).toBe(base)
    const req = { transactionID: 'tx-1' }
    const bound = storeWithReq(base, req)
    await bound.find({ collection: 'content' })
    await bound.create({ collection: 'social-drafts', data: {} })
    expect(seen).toHaveLength(2)
    expect(seen.every((args) => args.req === req)).toBe(true)
    expect(seen[0].collection).toBe('content')
  })
})

describe('CSI-04 automation source status', () => {
  const def = (trigger: any, overrides: Record<string, any> = {}) => ({
    trigger,
    status: 'active',
    requiresApproval: true,
    approvedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  })

  it('reports published-content as connected when it names a source', () => {
    expect(automationSourceStatus(def({ type: 'published-content', sourceType: 'article' }))).toBe(
      'content-connected',
    )
    expect(automationSourceStatus(def({ type: 'published-content' }))).toBe('not-connected')
    expect(
      automationSourceStatus(
        def({ type: 'published-content', sourceType: 'article' }, { status: 'draft' }),
      ),
    ).toBe('not-active')
    expect(
      automationSourceStatus(
        def({ type: 'published-content', sourceType: 'article' }, { approvedAt: null }),
      ),
    ).toBe('approval-required')
  })

  it('reports community-event as connected when it names an event or a source', () => {
    expect(
      automationSourceStatus(def({ type: 'community-event', event: COMMUNITY_ANNOUNCEMENT_EVENT })),
    ).toBe('community-connected')
    expect(
      automationSourceStatus(def({ type: 'community-event', sourceType: 'community-digest' })),
    ).toBe('community-connected')
    expect(automationSourceStatus(def({ type: 'community-event' }))).toBe('not-connected')
  })

  it('leaves the previously wired sources exactly as they were', () => {
    expect(automationSourceStatus(def({ type: 'confirmed-subscription' }))).toBe('connected')
    expect(automationSourceStatus(def({ type: 'form-action' }))).toBe('not-connected')
    expect(automationSourceStatus(def({ type: 'form-action', formId: 'form-1' }))).toBe(
      'form-connected',
    )
    expect(automationSourceStatus(def({ type: 'release-published' }))).toBe('not-connected')
    expect(automationSourceStatus(def({ type: 'anniversary' }))).toBe('not-connected')
  })
})
