/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * ACQ-01D — placement strategy, real-Payload acceptance (charter §7).
 *
 * Runs against a migrations-built PostgreSQL database. Proves:
 *
 *   - workbench prepare persists the per-account placement claim
 *     (placement + placementEvidenceAt) on the variant row and the
 *     §4 spec completes for a contract-proven destination;
 *   - an Instagram variant honestly assesses to manual instructions
 *     with no hub, and flips to bio-hub once a published hub exists
 *     (the ACQ-01C site resource is the evidence);
 *   - the dispatch gate: a queued item whose account record changed
 *     after its placement evidence blocks BEFORE any provider
 *     request — zero publish attempts, zero external posts, a
 *     terminal validation failure naming re-review — and after
 *     re-assessment the operator retry dispatches it, parking as a
 *     manual handoff whose payload carries the placement and its
 *     exact operator instructions;
 *   - an unassessed variant (pre-ACQ flow) dispatches exactly as
 *     before, with no placement keys invented for its handoff.
 */
import { randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { socialHash } from '../../src/modules/social/contracts'
import { assessDraftPlacements } from '../../src/modules/social/placement'
import { executeSocialQueueItem } from '../../src/modules/social/tasks'
import { prepareRepurposeWorkbench } from '../../src/modules/social/workbench'
import {
  assertFixtureSafeDatabase,
  buildRc2World,
  teardownRc2World,
  type Rc2World,
} from '../fixtures/rc2-world'

const nonce = randomUUID().slice(0, 8)
let payload: Payload
let world: Rc2World
let siteId = ''
let episodeId = ''
let blueskyAccountId = ''
let seedSeq = 0

beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  payload = await getPayload({ config })
  world = await buildRc2World(payload)
  siteId = world.siteA.siteId

  const show = await payload.create({
    collection: 'podcast-shows',
    data: {
      site: siteId,
      title: `ACQ-01D Show ${nonce}`,
      slug: `acq01d-show-${nonce}`,
      status: 'published',
    } as never,
    overrideAccess: true,
  })
  const episode = await payload.create({
    collection: 'podcast-episodes',
    data: {
      site: siteId,
      show: String(show.id),
      title: `ACQ-01D Episode ${nonce}`,
      slug: `acq01d-episode-${nonce}`,
      description:
        'The committee authorized the funds in March after a long public hearing. The agency distributed them in June.',
      status: 'published',
      membersOnly: false,
    } as never,
    overrideAccess: true,
  })
  episodeId = String(episode.id)

  const bluesky = await payload.create({
    collection: 'social-accounts',
    data: {
      site: siteId,
      displayName: `bluesky ${nonce}`,
      network: 'bluesky',
      actorType: 'site',
      externalAccountId: `did:plc:acq01d${nonce}`,
      capabilityState: 'available',
      capabilities: {},
    } as never,
    overrideAccess: true,
  })
  blueskyAccountId = String(bluesky.id)
}, 240_000)

afterAll(async () => {
  if (payload && world) await teardownRc2World(payload, world)
})

async function seedScheduledItem(input: {
  network: string
  accountData?: Record<string, unknown>
  variantData?: Record<string, unknown>
  text: string
  linkUrl: string
}) {
  const tag = `${input.network}-${nonce}-${++seedSeq}`
  const account = await (payload as any).create({
    collection: 'social-accounts',
    data: {
      site: siteId,
      network: input.network,
      actorType: 'site',
      displayName: `ACQ01D ${tag}`,
      externalAccountId: `acq01d-${tag}`,
      credentialHealth: 'healthy',
      capabilityState: 'available',
      capabilities: {},
      ...input.accountData,
    },
    overrideAccess: true,
  })
  const draft = await (payload as any).create({
    collection: 'social-drafts',
    data: {
      site: siteId,
      title: `ACQ01D Draft ${tag}`,
      status: 'approved',
      canonicalUrl: input.linkUrl,
    },
    overrideAccess: true,
  })
  const approvalHash = socialHash({
    network: input.network as never,
    text: input.text,
    linkUrl: input.linkUrl,
    attachments: [],
  })
  const variant = await (payload as any).create({
    collection: 'social-network-variants',
    data: {
      draft: String(draft.id),
      account: String(account.id),
      network: input.network,
      label: input.network,
      text: input.text,
      linkUrl: input.linkUrl,
      approvalHash,
      idempotencyKey: `acq01d-variant-${tag}`,
      ...input.variantData,
    },
    overrideAccess: true,
  })
  const queue = await (payload as any).create({
    collection: 'social-queue-items',
    data: {
      variant: String(variant.id),
      account: String(account.id),
      scheduledFor: new Date(Date.now() - 60_000).toISOString(),
      timeZone: 'UTC',
      status: 'scheduled',
      idempotencyKey: `scheduled:draft:${draft.id}:${variant.id}:${approvalHash}`,
    },
    overrideAccess: true,
  })
  return {
    accountId: String(account.id),
    draftId: String(draft.id),
    variantId: String(variant.id),
    queueId: String(queue.id),
  }
}

const countFor = async (collection: string, field: string, value: string) =>
  (
    await (payload as any).find({
      collection,
      where: { [field]: { equals: value } },
      limit: 0,
      depth: 0,
      overrideAccess: true,
    })
  ).totalDocs as number

describe('ACQ-01D placement strategy (real Payload)', () => {
  it('prepare persists the placement claim and completes the spec', async () => {
    const prepared = await prepareRepurposeWorkbench(payload as never, {
      siteId,
      sourceType: 'podcast-episode',
      sourceId: episodeId,
      accountIds: [blueskyAccountId],
      goalKind: 'member-signup',
    })
    expect(prepared.specValidation.complete).toBe(true)
    expect(prepared.spec.placement).toBe('direct-link')
    expect(prepared.spec.placementEvidenceAt).toBeTruthy()
    const variant = (await (payload as any).findByID({
      collection: 'social-network-variants',
      id: prepared.variants[0].variantId,
      depth: 0,
      overrideAccess: true,
    })) as any
    expect(variant.placement).toBe('direct-link')
    expect(variant.placementEvidenceAt).toBeTruthy()
    expect(prepared.variants[0].candidate.linkStrategy.assessed).toBe('direct-link')
    expect(prepared.variants[0].candidate.linkStrategy.assessment?.evidenceKind).toBe(
      'adapter-contract',
    )
  })

  it('instagram: manual instructions without a hub, bio-hub once one is published', async () => {
    const seeded = await seedScheduledItem({
      network: 'instagram',
      accountData: { capabilityState: 'manual-handoff', credentialHealth: 'not-configured' },
      text: 'Our new episode is live — link in bio.',
      linkUrl: 'https://example.com/listen',
    })
    const first = await assessDraftPlacements(payload as never, {
      siteId,
      draftId: seeded.draftId,
    })
    expect(first[0].assessment.placement).toBe('manual-instructions')

    const hub = await (payload as any).create({
      collection: 'link-hubs',
      data: {
        site: siteId,
        title: `ACQ-01D Hub ${nonce}`,
        path: '/links',
        status: 'draft',
        visibility: 'public',
        primaryLabel: 'Join us',
        primaryTargetPath: '/members/join',
      },
      overrideAccess: true,
    })
    await (payload as any).update({
      collection: 'link-hubs',
      id: hub.id,
      data: { status: 'published' },
      overrideAccess: true,
    })
    const second = await assessDraftPlacements(payload as never, {
      siteId,
      draftId: seeded.draftId,
    })
    expect(second[0].assessment.placement).toBe('bio-hub')
    expect(second[0].assessment.evidenceKind).toBe('site-resource')
    const variant = (await (payload as any).findByID({
      collection: 'social-network-variants',
      id: seeded.variantId,
      depth: 0,
      overrideAccess: true,
    })) as any
    expect(variant.placement).toBe('bio-hub')
    expect(variant.placementEvidenceAt).toBeTruthy()
  })

  it('dispatch gate blocks after an account change; re-review + operator retry restores dispatch', async () => {
    const evidenceAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
    const seeded = await seedScheduledItem({
      network: 'facebook',
      variantData: { placement: 'direct-link', placementEvidenceAt: evidenceAt },
      text: 'Our new episode is live.',
      linkUrl: 'https://example.com/listen',
    })
    // A material account change after the evidence was taken.
    await (payload as any).update({
      collection: 'social-accounts',
      id: seeded.accountId,
      data: { displayName: `ACQ01D changed ${nonce}` },
      overrideAccess: true,
    })

    const blocked: any = await executeSocialQueueItem(payload, {
      queueItemId: seeded.queueId,
      workerId: 'acq01d-test',
    })
    expect(blocked.output.status).toBe('failed')
    expect(blocked.output.placementBlocked).toBe(true)
    const queueRow = (await (payload as any).findByID({
      collection: 'social-queue-items',
      id: seeded.queueId,
      depth: 0,
      overrideAccess: true,
    })) as any
    expect(queueRow.status).toBe('failed')
    expect(String(queueRow.deadLetterReason?.message ?? '')).toContain(
      'Placement re-review required',
    )
    // No provider request was made: zero attempts, zero external posts.
    expect(await countFor('social-publish-attempts', 'queueItem', seeded.queueId)).toBe(0)
    expect(await countFor('external-posts', 'variant', seeded.variantId)).toBe(0)

    // Re-review: fresh evidence, then the operator retry dispatches.
    const review = await assessDraftPlacements(payload as never, {
      siteId,
      draftId: seeded.draftId,
    })
    expect(review[0].assessment.placement).toBe('direct-link')
    const retried: any = await executeSocialQueueItem(payload, {
      queueItemId: seeded.queueId,
      workerId: 'acq01d-test',
      mode: 'retry',
      operatorRequested: true,
    })
    expect(retried.output.status).toBe('manual-handoff')
    expect(retried.output.handoff.placement).toBe('direct-link')
    expect(String(retried.output.handoff.placementInstructions)).toContain(
      'the post itself carries',
    )
    const parkedRow = (await (payload as any).findByID({
      collection: 'social-queue-items',
      id: seeded.queueId,
      depth: 0,
      overrideAccess: true,
    })) as any
    expect(parkedRow.handoff.placement).toBe('direct-link')
  })

  it('an unassessed variant dispatches exactly as before (no invented placement)', async () => {
    const seeded = await seedScheduledItem({
      network: 'facebook',
      text: 'A legacy post with no placement assessment.',
      linkUrl: 'https://example.com/legacy',
    })
    const dispatched: any = await executeSocialQueueItem(payload, {
      queueItemId: seeded.queueId,
      workerId: 'acq01d-test',
    })
    expect(dispatched.output.status).toBe('manual-handoff')
    expect('placement' in (dispatched.output.handoff ?? {})).toBe(false)
  })
})
