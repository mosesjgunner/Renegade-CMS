/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * CSI-01 — canonical source adapter contract + enqueue service,
 * real-Payload acceptance.
 *
 * Drives `enqueueSocialDistribution` against a real Payload/PostgreSQL
 * instance and verifies the persisted rows in the social system's own
 * collections:
 *
 *   - an eligible article enqueues as exactly the drafts route's
 *     persistence shape (one social-draft born 'draft' with
 *     requiresReview, one variant per destination account, variant
 *     rows carrying the deterministic intent idempotency key);
 *   - a duplicate enqueue (replay/restart shape) creates nothing —
 *     the same draft and variants are returned, counts unchanged;
 *   - an ineligible article (unpublished) is refused with zero
 *     social-draft/social-network-variant rows written;
 *   - an unregistered source type is rejected;
 *   - a destination account of another site is refused (TA-P1-1).
 */
import { randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { enqueueSocialDistribution } from '../../src/modules/social/enqueue'

const nonce = randomUUID().slice(0, 8)
let payload: Payload
let siteId = ''
let otherSiteId = ''
let userId = ''
let blueskyAccountId = ''
let xAccountId = ''
let foreignAccountId = ''
let articleId = ''
let draftArticleId = ''

const createAccount = async (site: string, network: string, externalAccountId: string) =>
  payload.create({
    collection: 'social-accounts',
    data: {
      site,
      displayName: `${network} ${nonce}`,
      network,
      actorType: 'site',
      externalAccountId,
      capabilityState: 'available',
      capabilities: {},
    } as never,
    overrideAccess: true,
  })

beforeAll(async () => {
  payload = await getPayload({ config })
  const site = await payload.create({
    collection: 'sites',
    data: {
      name: `CSI-01 ${nonce}`,
      slug: `csi01-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  })
  siteId = String(site.id)
  const otherSite = await payload.create({
    collection: 'sites',
    data: {
      name: `CSI-01 other ${nonce}`,
      slug: `csi01-other-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  })
  otherSiteId = String(otherSite.id)

  const user = await payload.create({
    collection: 'users',
    data: { email: `csi01-operator-${nonce}@example.test`, role: 'administrator' } as never,
    overrideAccess: true,
  })
  userId = String(user.id)

  blueskyAccountId = String((await createAccount(siteId, 'bluesky', `did:plc:csi01${nonce}`)).id)
  // NOTE: 'x', not 'mastodon' — the migration chain's social_accounts
  // network enum predates mastodon/pinterest/telegram/discord, so
  // those networks cannot be persisted as accounts on a
  // migration-built database at this base commit (pre-existing gap,
  // flagged in the CSI-01 lane report; unit coverage uses mastodon).
  xAccountId = String((await createAccount(siteId, 'x', `csi01-${nonce}`)).id)
  foreignAccountId = String(
    (await createAccount(otherSiteId, 'bluesky', `did:plc:foreign${nonce}`)).id,
  )

  const body = (value: string) => ({
    root: {
      type: 'root',
      version: 1,
      children: [
        { type: 'paragraph', version: 1, children: [{ type: 'text', version: 1, text: value }] },
      ],
    },
  })

  const article = await payload.create({
    collection: 'content',
    data: {
      site: siteId,
      contentType: 'article',
      title: `CSI-01 Article ${nonce}`,
      slug: `csi01-article-${nonce}`,
      summary: 'A short summary for distribution.',
      body: body('The article body.'),
      canonicalUrl: `/articles/csi01-article-${nonce}`,
      visibility: 'public',
      moderationState: 'clear',
      status: 'published',
    } as never,
    overrideAccess: true,
  })
  articleId = String(article.id)

  const draftArticle = await payload.create({
    collection: 'content',
    data: {
      site: siteId,
      contentType: 'article',
      title: `CSI-01 Draft Article ${nonce}`,
      slug: `csi01-draft-article-${nonce}`,
      summary: 'Not yet published.',
      canonicalUrl: `/articles/csi01-draft-article-${nonce}`,
      visibility: 'public',
      moderationState: 'clear',
      status: 'draft',
    } as never,
    overrideAccess: true,
  })
  draftArticleId = String(draftArticle.id)
})

afterAll(async () => {
  await payload.destroy()
})

const countDrafts = async () =>
  (
    await payload.find({
      collection: 'social-drafts',
      where: { site: { equals: siteId } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    })
  ).docs.length

const countVariants = async () =>
  (
    await payload.find({
      collection: 'social-network-variants',
      where: { idempotencyKey: { contains: 'src:article:' } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    })
  ).docs.length

describe('CSI-01 enqueue service (real Payload)', () => {
  it('enqueues a published article into the existing draft+variant shape', async () => {
    const result = await enqueueSocialDistribution(payload as never, {
      sourceType: 'article',
      sourceId: articleId,
      siteId,
      createdById: userId,
    })
    expect(result.enqueued).toBe(true)
    if (!result.enqueued) throw new Error('expected enqueue')
    expect(result.created).toBe(true)
    expect(result.variantIds).toHaveLength(2)

    const draft = await payload.findByID({
      collection: 'social-drafts',
      id: result.draftId,
      depth: 0,
      overrideAccess: true,
    })
    expect(draft).toMatchObject({
      title: `CSI-01 Article ${nonce}`,
      canonicalUrl: `/articles/csi01-article-${nonce}`,
      status: 'draft',
      requiresReview: true,
    })
    expect(String((draft as any).site?.id ?? (draft as any).site)).toBe(siteId)
    expect(String((draft as any).sourceContent?.id ?? (draft as any).sourceContent)).toBe(articleId)
    expect((draft as any).provenance).toMatchObject({
      source: 'source-adapter',
      sourceType: 'article',
      sourceId: articleId,
      intentKey: result.intentKey,
    })

    const variants = await payload.find({
      collection: 'social-network-variants',
      where: { draft: { equals: result.draftId } },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    })
    expect(variants.docs).toHaveLength(2)
    for (const variant of variants.docs as any[]) {
      expect(variant.status).toBe('draft')
      expect(variant.linkUrl).toBe(`/articles/csi01-article-${nonce}`)
      expect(variant.idempotencyKey).toBe(
        `${result.intentKey}:${String(variant.account?.id ?? variant.account)}`,
      )
      expect([blueskyAccountId, xAccountId]).toContain(
        String(variant.account?.id ?? variant.account),
      )
    }
  })

  it('duplicate enqueue creates nothing (A07 intent half)', async () => {
    const draftsBefore = await countDrafts()
    const variantsBefore = await countVariants()
    const again = await enqueueSocialDistribution(payload as never, {
      sourceType: 'article',
      sourceId: articleId,
      siteId,
      createdById: userId,
    })
    expect(again.enqueued).toBe(true)
    if (!again.enqueued) throw new Error('expected enqueue')
    expect(again.created).toBe(false)
    expect(await countDrafts()).toBe(draftsBefore)
    expect(await countVariants()).toBe(variantsBefore)
  })

  it('refuses an unpublished article with zero rows written', async () => {
    const draftsBefore = await countDrafts()
    await expect(
      enqueueSocialDistribution(payload as never, {
        sourceType: 'article',
        sourceId: draftArticleId,
        siteId,
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_SOURCE_NOT_ELIGIBLE' })
    expect(await countDrafts()).toBe(draftsBefore)
  })

  it('rejects an unregistered source type', async () => {
    await expect(
      enqueueSocialDistribution(payload as never, {
        sourceType: 'forum-thread',
        sourceId: 'whatever',
        siteId,
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_SOURCE_TYPE_UNREGISTERED' })
  })

  it('refuses a destination account of another site (TA-P1-1)', async () => {
    await expect(
      enqueueSocialDistribution(payload as never, {
        sourceType: 'article',
        sourceId: articleId,
        siteId,
        accountIds: [foreignAccountId],
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_ACCOUNT_SITE_MISMATCH' })
  })
})
