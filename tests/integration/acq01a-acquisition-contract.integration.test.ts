/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * ACQ-01A — the acquisition contract, real-Payload acceptance.
 *
 * Runs against a migrations-built PostgreSQL database (the harness
 * DB is migrated, never pushed — the CSI-04 lesson: a pushed schema
 * auto-includes new columns and hides a missing migration). Proves:
 *
 *   - the ACQ-01A migration's columns exist and persist: a campaign
 *     carries goalKind, destinationType/Ref, locale and an
 *     acquisition key; a variant carries placement +
 *     placementEvidenceAt;
 *   - the acquisition key is unique per site (a duplicate on the
 *     same site is refused by the database) and reusable across
 *     sites; campaigns without a key never collide;
 *   - the §4 assembly exists in real rows: campaign ← social-draft
 *     (existing `campaign` relationship) ← variant, with the source
 *     provenance the CSI-01 enqueue writes;
 *   - an unassessed variant reads back placement-less, which the
 *     contract treats as unsupported.
 */
import { randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import {
  effectivePlacement,
  generateAcquisitionKey,
  validateAcquisitionSpec,
} from '../../src/modules/social/acquisition'

const nonce = randomUUID().slice(0, 8)
let payload: Payload
let siteId = ''
let otherSiteId = ''
let accountId = ''

const createSite = async (label: string) =>
  payload.create({
    collection: 'sites',
    data: {
      name: `ACQ-01A ${label} ${nonce}`,
      slug: `acq01a-${label}-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  })

const createCampaign = async (site: string, data: Record<string, unknown>) =>
  payload.create({
    collection: 'campaigns',
    data: {
      site,
      title: `ACQ-01A campaign ${nonce}`,
      status: 'draft',
      visibility: 'public',
      ...data,
    } as never,
    overrideAccess: true,
  })

beforeAll(async () => {
  payload = await getPayload({ config })
  siteId = String((await createSite('main')).id)
  otherSiteId = String((await createSite('other')).id)
  const account = await payload.create({
    collection: 'social-accounts',
    data: {
      site: siteId,
      displayName: `bluesky ${nonce}`,
      network: 'bluesky',
      actorType: 'site',
      externalAccountId: `did:plc:acq01a${nonce}`,
      capabilityState: 'available',
      capabilities: {},
    } as never,
    overrideAccess: true,
  })
  accountId = String(account.id)
})

afterAll(async () => {
  await payload.db.destroy?.().catch(() => undefined)
})

describe('ACQ-01A acquisition contract (migrations-built database)', () => {
  it('persists the campaign acquisition fields and the variant placement', async () => {
    const key = generateAcquisitionKey()
    const campaign = await createCampaign(siteId, {
      goalKind: 'member-signup',
      destinationType: 'canonical-source',
      destinationRef: '/articles/launch',
      locale: 'en',
      acquisitionKey: key,
    })
    expect(campaign.goalKind).toBe('member-signup')
    expect(campaign.destinationType).toBe('canonical-source')
    expect(campaign.destinationRef).toBe('/articles/launch')
    expect(campaign.locale).toBe('en')
    expect(campaign.acquisitionKey).toBe(key)

    const draft = await payload.create({
      collection: 'social-drafts',
      data: {
        site: siteId,
        title: `ACQ-01A draft ${nonce}`,
        campaign: String(campaign.id),
        canonicalUrl: '/articles/launch',
        provenance: {
          source: 'source-adapter',
          sourceType: 'article',
          sourceId: 'content-1',
          sourceRevision: 'rev:1',
          intentKey: `src:article:${siteId}:content-1:rev:1`,
        },
      } as never,
      overrideAccess: true,
    })

    const variant = await payload.create({
      collection: 'social-network-variants',
      data: {
        draft: String(draft.id),
        account: accountId,
        label: 'bluesky variant',
        network: 'bluesky',
        text: 'Launch post',
        linkUrl: '/articles/launch',
        placement: 'direct-link',
        placementEvidenceAt: '2026-12-15T00:00:00.000Z',
        idempotencyKey: `acq01a-${nonce}`,
      } as never,
      overrideAccess: true,
    })
    expect(variant.placement).toBe('direct-link')
    expect(variant.placementEvidenceAt).toBeTruthy()

    // The assembled §4 specification over real rows validates complete.
    const verdict = validateAcquisitionSpec({
      siteId,
      campaignId: String(campaign.id),
      acquisitionKey: key,
      sourceType: 'article',
      sourceId: 'content-1',
      sourceRevision: 'rev:1',
      canonicalUrl: '/articles/launch',
      destinationType: campaign.destinationType,
      destinationRef: campaign.destinationRef,
      goalKind: campaign.goalKind,
      locale: campaign.locale,
      accountId,
      network: 'bluesky',
      variantId: String(variant.id),
      placement: variant.placement,
      placementEvidenceAt: '2026-12-15T00:00:00.000Z',
    })
    expect(verdict).toEqual({ complete: true, missing: [] })
  })

  it('enforces acquisition-key uniqueness per site, and only per site', async () => {
    const key = generateAcquisitionKey()
    await createCampaign(siteId, { acquisitionKey: key })
    await expect(createCampaign(siteId, { acquisitionKey: key })).rejects.toThrow()
    // The same key on another site is a different campaign entirely.
    const foreign = await createCampaign(otherSiteId, { acquisitionKey: key })
    expect(foreign.acquisitionKey).toBe(key)
    // Campaigns without a key never collide with each other.
    await createCampaign(siteId, {})
    await createCampaign(siteId, {})
  })

  it('an unassessed variant persists placement-less and reads as unsupported', async () => {
    const draft = await payload.create({
      collection: 'social-drafts',
      data: { site: siteId, title: `ACQ-01A bare draft ${nonce}` } as never,
      overrideAccess: true,
    })
    const variant = await payload.create({
      collection: 'social-network-variants',
      data: {
        draft: String(draft.id),
        account: accountId,
        label: 'bare variant',
        network: 'bluesky',
        text: 'Bare post',
        idempotencyKey: `acq01a-bare-${nonce}`,
      } as never,
      overrideAccess: true,
    })
    expect(variant.placement ?? null).toBeNull()
    expect(effectivePlacement(variant as any)).toBe('unsupported')
  })
})
