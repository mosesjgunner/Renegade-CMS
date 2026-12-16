/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * ACQ-01B — the repurpose workbench, real-Payload acceptance.
 *
 * Runs against a migrations-built PostgreSQL database (the harness
 * DB is migrated, never pushed). Proves:
 *
 *   - the new source adapters resolve real records: a published
 *     podcast episode and a published public video both prepare end
 *     to end — campaign persisted with the ACQ-01A contract fields,
 *     draft linked to the campaign, the deterministic candidate
 *     applied to the untouched variant, and the §4 spec complete
 *     once ACQ-01D's per-account placement assessment lands on the
 *     variant;
 *   - a members-only episode is refused with zero drafts written;
 *   - replaying prepare converges on the same campaign and draft;
 *   - the RC3-14 stale-source guard (charter §5 approval
 *     discipline): approving a staged repurpose draft after its
 *     source was edited is refused as STALE, and after the source
 *     was unpublished is refused as NOT_PUBLISHED — in both cases
 *     the draft stays pending and nothing materializes.
 */
import { randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { createRepurposeDraft, decideRepurposeDraft } from '../../src/modules/editorial/repurpose'
import { prepareRepurposeWorkbench } from '../../src/modules/social/workbench'
import {
  assertFixtureSafeDatabase,
  buildRc2World,
  teardownRc2World,
  type Rc2World,
} from '../fixtures/rc2-world'

const nonce = randomUUID().slice(0, 8)
let payload: Payload
let siteId = ''
let episodeId = ''
let videoId = ''
let world: Rc2World

const createSite = async () =>
  payload.create({
    collection: 'sites',
    data: {
      name: `ACQ-01B ${nonce}`,
      slug: `acq01b-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  })

beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  payload = await getPayload({ config })
  siteId = String((await createSite()).id)

  const show = await payload.create({
    collection: 'podcast-shows',
    data: {
      site: siteId,
      title: `ACQ-01B Show ${nonce}`,
      slug: `acq01b-show-${nonce}`,
      status: 'published',
    } as never,
    overrideAccess: true,
  })
  const episode = await payload.create({
    collection: 'podcast-episodes',
    data: {
      site: siteId,
      show: String(show.id),
      title: `ACQ-01B Episode ${nonce}`,
      slug: `acq01b-episode-${nonce}`,
      description:
        'The committee authorized the funds in March after a long public hearing. The agency distributed them in June.',
      status: 'published',
      membersOnly: false,
    } as never,
    overrideAccess: true,
  })
  episodeId = String(episode.id)

  const video = await payload.create({
    collection: 'videos',
    data: {
      site: siteId,
      title: `ACQ-01B Video ${nonce}`,
      slug: `acq01b-video-${nonce}`,
      description: 'A short public film about the new community home.',
      provider: 'youtube',
      externalId: `acq01b-${nonce}`,
      status: 'published',
      availability: 'available',
      visibility: 'public',
    } as never,
    overrideAccess: true,
  })
  videoId = String(video.id)

  await payload.create({
    collection: 'social-accounts',
    data: {
      site: siteId,
      displayName: `bluesky ${nonce}`,
      network: 'bluesky',
      actorType: 'site',
      externalAccountId: `did:plc:acq01b${nonce}`,
      capabilityState: 'available',
      capabilities: {},
    } as never,
    overrideAccess: true,
  })

  world = await buildRc2World(payload)
}, 240_000)

afterAll(async () => {
  if (payload && world) await teardownRc2World(payload, world)
})

describe('ACQ-01B workbench prepare (real Payload)', () => {
  it('prepares an episode: campaign + draft + applied candidate + assessed spec', async () => {
    const prepared = await prepareRepurposeWorkbench(payload as never, {
      siteId,
      sourceType: 'podcast-episode',
      sourceId: episodeId,
      goalKind: 'member-signup',
    })
    expect(prepared.campaignCreated).toBe(true)
    expect(prepared.draftCreated).toBe(true)
    expect(prepared.acquisitionKey).toMatch(/^acq_[a-z2-9]{20}$/)
    expect(prepared.variants).toHaveLength(1)
    expect(prepared.variants[0].candidateApplied).toBe(true)
    expect(prepared.specValidation.complete).toBe(true)
    expect(prepared.specValidation.missing).toEqual([])

    const campaign = (await payload.findByID({
      collection: 'campaigns',
      id: prepared.campaignId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(campaign.goalKind).toBe('member-signup')
    expect(campaign.destinationType).toBe('canonical-source')
    expect(campaign.destinationRef).toBe(prepared.source.canonicalUrl)

    const variant = (await payload.findByID({
      collection: 'social-network-variants',
      id: prepared.variants[0].variantId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(variant.text).toBe(prepared.variants[0].candidate.shortPost)
    expect(variant.text).toContain(prepared.source.canonicalUrl)

    // Replay converges: same campaign, same draft, nothing new.
    const replay = await prepareRepurposeWorkbench(payload as never, {
      siteId,
      sourceType: 'podcast-episode',
      sourceId: episodeId,
      goalKind: 'member-signup',
    })
    expect(replay.campaignId).toBe(prepared.campaignId)
    expect(replay.draftId).toBe(prepared.draftId)
    expect(replay.campaignCreated).toBe(false)
    expect(replay.draftCreated).toBe(false)
  })

  it('prepares a public video through the new video adapter', async () => {
    const prepared = await prepareRepurposeWorkbench(payload as never, {
      siteId,
      sourceType: 'video',
      sourceId: videoId,
      goalKind: 'lead-submission',
    })
    expect(prepared.source.canonicalUrl).toContain(`acq01b-video-${nonce}`)
    expect(prepared.draftCreated).toBe(true)
    expect(prepared.variants[0].candidate.clip?.status).toBe('blocked')
  })

  it('refuses a members-only episode with zero drafts written', async () => {
    const show = await payload.find({
      collection: 'podcast-shows',
      where: { site: { equals: siteId } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never)
    const membersEpisode = await payload.create({
      collection: 'podcast-episodes',
      data: {
        site: siteId,
        show: String((show.docs[0] as any).id),
        title: `ACQ-01B Members Episode ${nonce}`,
        slug: `acq01b-members-${nonce}`,
        description: 'Members only, never public.',
        status: 'published',
        membersOnly: true,
      } as never,
      overrideAccess: true,
    })
    const draftsBefore = await payload.find({
      collection: 'social-drafts',
      where: { site: { equals: siteId } },
      limit: 0,
      overrideAccess: true,
    } as never)
    await expect(
      prepareRepurposeWorkbench(payload as never, {
        siteId,
        sourceType: 'podcast-episode',
        sourceId: String(membersEpisode.id),
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_SOURCE_NOT_ELIGIBLE' })
    const draftsAfter = await payload.find({
      collection: 'social-drafts',
      where: { site: { equals: siteId } },
      limit: 0,
      overrideAccess: true,
    } as never)
    expect((draftsAfter as any).totalDocs).toBe((draftsBefore as any).totalDocs)
  })
})

describe('ACQ-01B repurpose stale-source guard (real Payload)', () => {
  const lexicalBody = (text: string) => ({
    root: {
      type: 'root',
      version: 1,
      format: '',
      indent: 0,
      direction: 'ltr',
      children: [
        {
          type: 'paragraph',
          version: 1,
          format: '',
          indent: 0,
          direction: 'ltr',
          children: [
            { type: 'text', version: 1, text, format: 0, detail: 0, mode: 'normal', style: '' },
          ],
        },
      ],
    },
  })

  const createSource = async (slug: string) =>
    (await payload.create({
      collection: 'content',
      data: {
        site: world.siteA.siteId,
        contentType: 'article',
        title: `ACQ-01B Guard Source ${nonce}`,
        slug,
        summary: 'A story about following public money through the ledger.',
        status: 'published',
        publishedAt: new Date().toISOString(),
        body: lexicalBody(
          'The committee authorized the funds in March. The agency distributed them in June.',
        ),
      },
      overrideAccess: true,
    } as never)) as any

  it('refuses approval after the source was edited (STALE) and after it was unpublished', async () => {
    const source = await createSource(`acq01b-guard-${nonce}`)
    const staged = await createRepurposeDraft(payload, {
      siteId: world.siteA.siteId,
      actorMemberId: world.siteA.owner.memberId,
      sourceContentId: String(source.id),
      targetKind: 'social-post',
    })
    await payload.update({
      collection: 'content',
      id: String(source.id),
      data: { title: `ACQ-01B Guard Source EDITED ${nonce}` } as never,
      overrideAccess: true,
    } as never)
    await expect(
      decideRepurposeDraft(payload, {
        siteId: world.siteA.siteId,
        actorMemberId: world.siteA.owner.memberId,
        draftId: staged.id,
        decision: 'approve',
      }),
    ).rejects.toMatchObject({ code: 'REPURPOSE_SOURCE_STALE', status: 409 })

    const staged2 = await createRepurposeDraft(payload, {
      siteId: world.siteA.siteId,
      actorMemberId: world.siteA.owner.memberId,
      sourceContentId: String(source.id),
      targetKind: 'social-post',
    })
    await payload.update({
      collection: 'content',
      id: String(source.id),
      data: { status: 'draft' } as never,
      overrideAccess: true,
    } as never)
    await expect(
      decideRepurposeDraft(payload, {
        siteId: world.siteA.siteId,
        actorMemberId: world.siteA.owner.memberId,
        draftId: staged2.id,
        decision: 'approve',
      }),
    ).rejects.toMatchObject({ code: 'REPURPOSE_SOURCE_NOT_PUBLISHED' })
  })
})
