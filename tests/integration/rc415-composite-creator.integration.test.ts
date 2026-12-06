/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-15 — the creator composite: ONE world, the full chain
 * author → media → publish → distribute, with a failure/retry leg.
 *
 * This closes the author→media→publish→distribute chaining gap: the
 * legs were previously proven only in separate worlds — publishing in
 * rc404, media in rc406, the coordinated release in rc314, and the
 * social journey in rc316. Here a single article on a single rc2-world
 * site is authored, given a hero image uploaded through the real
 * POST /api/media/upload route, published through the editorial
 * review/schedule flow, read back publicly WITH its hero media, and
 * then pinned into a coordinated release (article + social
 * distribution + newsletter) and executed.
 *
 * The newsletter is deliberately left in draft (not release-ready) —
 * the single injected channel failure, exactly as rc314 engineers it —
 * so the first execution must land partially-failed: article and
 * social succeed, newsletter fails visibly. After the channel is
 * fixed, retryRelease completes the release by executing ONLY the
 * failed item: the article item's attempt count stays 1 (no duplicate
 * publish) and the acknowledged social delivery is never repeated
 * (exactly one persisted queue item across both runs).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'
import sharp from 'sharp'

import config from '../../src/payload.config'
import { POST as mediaUploadRoute } from '../../src/app/(frontend)/api/media/upload/route'
import {
  createEditorialArticle,
  decideEditorialReview,
  loadBundleByArticleId,
  loadPublishedArticleByPath,
  publishScheduledArticle,
  requestEditorialReview,
  scheduleEditorialPublication,
} from '../../src/modules/editorial/persistence'
import { attachMediaToContent } from '../../src/modules/media/workflow'
import {
  approveRelease,
  createRelease,
  evaluatePreflight,
  executeRelease,
  getReleaseDetail,
  pinArtifact,
  retryRelease,
  scheduleRelease,
  submitReleaseForReview,
} from '../../src/modules/releases/service'
import { socialHash } from '../../src/modules/social/contracts'
import { encryptSecret } from '../../src/modules/social/security'
import {
  assertFixtureSafeDatabase,
  buildRc2World,
  operatorSession,
  teardownRc2World,
  type Rc2World,
} from '../fixtures/rc2-world'

const FIXTURE = 'http://127.0.0.1:13160'

async function fixtureUp(): Promise<boolean> {
  try {
    const res = await fetch(`${FIXTURE}/state`)
    return res.ok
  } catch {
    return false
  }
}

describe('RC4-15: creator composite — author → media → publish → distribute', () => {
  let payload: Payload
  let world: Rc2World
  let fixtureProc: ChildProcess | null = null
  const originalAllowedOrigins = process.env.SOCIAL_LOCAL_ADAPTER_ORIGINS
  const suffix = randomUUID().slice(0, 8)

  let assetId = ''
  let articleId = ''
  let contentId = ''
  let slug = ''
  let path = ''
  let publishedRevisionId = ''
  let releaseId = ''
  let scheduleMutationId = ''
  let emailId = ''
  let variantId = ''

  const idOf = (value: unknown): string => {
    if (typeof value === 'string') return value
    if (value && typeof value === 'object' && 'id' in value) return String((value as any).id)
    return String(value ?? '')
  }

  function itemStates(detail: any) {
    const items = detail.artifacts || detail.executionItems || []
    return Object.fromEntries(
      items.map((item: any) => [item.targetType, { status: item.status, attempts: item.attempts }]),
    )
  }

  async function releaseQueueItems() {
    const result = await (payload as any).db.pool.query(
      `SELECT id, status, idempotency_key FROM social_queue_items WHERE idempotency_key LIKE $1`,
      [`release:${releaseId}:%`],
    )
    return result.rows as any[]
  }

  beforeAll(async () => {
    process.env.SOCIAL_LOCAL_ADAPTER_ORIGINS = FIXTURE
    assertFixtureSafeDatabase(process.env.DATABASE_URL)
    if (await fixtureUp()) throw new Error('RC415 fixture port is already occupied')
    fixtureProc = spawn('node', ['tests/rc03/provider-fixture.mjs'], {
      cwd: process.cwd(),
      stdio: 'ignore',
      env: { ...process.env, SOCIAL_FIXTURE_PORT: '13160' },
    })
    const t0 = Date.now()
    while (!(await fixtureUp())) {
      if (Date.now() - t0 > 30_000) throw new Error('provider fixture did not start')
      await new Promise((r) => setTimeout(r, 500))
    }
    payload = await getPayload({ config })
    world = await buildRc2World(payload)
  }, 240_000)

  afterAll(async () => {
    if (payload && world) await teardownRc2World(payload, world)
    fixtureProc?.kill()
    if (originalAllowedOrigins === undefined) delete process.env.SOCIAL_LOCAL_ADAPTER_ORIGINS
    else process.env.SOCIAL_LOCAL_ADAPTER_ORIGINS = originalAllowedOrigins
  })

  it('media leg: uploads a real image through POST /api/media/upload with a staff passkey session', async () => {
    const siteId = world.siteA.siteId
    // A real PNG, rendered in-test (random tint so the per-site blob
    // checksum never collides with an earlier run's upload).
    const png = await sharp({
      create: {
        width: 64,
        height: 64,
        channels: 3,
        background: {
          r: Math.floor(Math.random() * 200) + 20,
          g: Math.floor(Math.random() * 200) + 20,
          b: Math.floor(Math.random() * 200) + 20,
        },
      },
    })
      .png()
      .toBuffer()

    const session = await operatorSession(payload, world.siteA.owner)
    const form = new FormData()
    form.set('siteId', siteId)
    form.set('scopeKind', 'site')
    form.set('title', `RC415 Hero ${suffix}`)
    form.set('altText', `RC415 hero image ${suffix}`)
    form.set('file', new File([png], `rc415-hero-${suffix}.png`, { type: 'image/png' }))

    const response = await mediaUploadRoute(
      new Request(`${world.siteA.origin}/api/media/upload`, {
        method: 'POST',
        headers: { cookie: session.get('cookie') ?? '' },
        body: form,
      }),
    )
    expect(response.status, await response.clone().text()).toBe(201)
    const body = await response.json()
    assetId = String(body.asset.id)
    expect(assetId).toBeTruthy()
    expect(body.asset.mimeType).toBe('image/png')
    expect(body.asset.kind).toBe('image')
    expect(body.url).toBe(`/media/${assetId}`)

    const persisted = (await payload.findByID({
      collection: 'media-assets',
      id: assetId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(String(persisted.site)).toBe(siteId)
    expect(persisted.processingState).toBe('ready')
  }, 120_000)

  it('author + publish: creates the article, attaches the hero, publishes it, and the public readback carries the media', async () => {
    const siteId = world.siteA.siteId
    const publicationId = world.siteA.blogPublicationId
    const authorUserId = String(world.siteA.owner.userId)
    const editorUserId = String(world.siteA.editor.userId)
    slug = `rc415-composite-${suffix}`
    path = `/articles/${slug}`

    const bundle = await createEditorialArticle(payload, {
      siteId,
      publicationId,
      title: `RC415 Composite Story ${suffix}`,
      slug,
      canonicalPath: path,
      summary: 'The RC4-15 creator composite story.',
      sourceMarkdown: '# Composite\n\nOne story, authored, illustrated, published, distributed.',
      actor: { id: authorUserId, role: 'author' },
      actorUserId: authorUserId,
    })
    articleId = String(bundle.article.id)
    contentId = String(bundle.content.id)

    // Attach the uploaded asset as the article's hero media through
    // the production attachment path.
    await attachMediaToContent(payload, world.siteA.owner.user, {
      scope: { kind: 'site', siteId },
      mediaId: assetId,
      contentId,
    })
    const withHero = (await payload.findByID({
      collection: 'content',
      id: contentId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(idOf(withHero.heroMedia)).toBe(assetId)
    expect(withHero.status).toBe('draft')

    // Not publicly reachable while a draft.
    await expect(loadPublishedArticleByPath(payload, { siteId, path })).rejects.toThrow(
      /not found/i,
    )

    // Review → approve → schedule → publish (the rc404 flow).
    await requestEditorialReview(payload, {
      articleId,
      actor: { id: authorUserId, role: 'author' },
    })
    await decideEditorialReview(payload, {
      articleId,
      actor: { id: editorUserId, role: 'editor' },
      approved: true,
    })
    const publishKey = `rc415-publish-${suffix}`
    await scheduleEditorialPublication(payload, {
      articleId,
      actor: { id: authorUserId, role: 'publisher' },
      scheduledFor: '2026-01-01T00:00:00.000Z',
      timeZone: 'UTC',
      idempotencyKey: publishKey,
    })
    await expect(
      publishScheduledArticle(payload, {
        articleId,
        actor: { id: authorUserId, role: 'publisher' },
        idempotencyKey: publishKey,
        now: '2026-01-01T00:01:00.000Z',
      }),
    ).resolves.toBe(true)

    // Public readback: the article WITH its hero media attached.
    const published = await loadPublishedArticleByPath(payload, { siteId, path })
    expect(published.preview).toBe(false)
    expect(published.bodyText).toContain('authored, illustrated, published, distributed')
    expect(published.heroMedia?.id).toBe(assetId)

    const after = await loadBundleByArticleId(payload, articleId)
    publishedRevisionId = idOf((after.article as any).latestPublishedRevision)
    expect(publishedRevisionId).toBeTruthy()
    expect(String(after.content.status)).toBe('published')
  }, 120_000)

  it('distribute setup: pins article + social + a deliberately unready newsletter into one release and schedules it', async () => {
    const siteId = world.siteA.siteId
    const publicationId = world.siteA.blogPublicationId
    const editorUserId = String(world.siteA.editor.userId)
    const linkUrl = `${world.siteA.origin}${path}`

    // The source-linked social draft with one approved Bluesky
    // variant, delivered through the local provider fixture (rc314).
    const account = (await payload.create({
      collection: 'social-accounts' as never,
      data: {
        site: siteId,
        network: 'bluesky',
        actorType: 'site',
        displayName: `RC415 Account ${suffix}`,
        externalAccountId: `rc415-${suffix}`,
        credentialHealth: 'healthy',
        connectionReference: `enc:${encryptSecret(
          JSON.stringify({ identifier: `rc415-${suffix}`, appPassword: 'pw', service: FIXTURE }),
        )}`,
      },
      overrideAccess: true,
    } as never)) as any
    const draft = (await payload.create({
      collection: 'social-drafts' as never,
      data: {
        site: siteId,
        title: `RC415 Announcement ${suffix}`,
        status: 'approved',
        canonicalUrl: linkUrl,
        sourceContent: contentId,
      },
      overrideAccess: true,
    } as never)) as any
    const text = `Our composite story is live: ${suffix}`
    const variant = (await payload.create({
      collection: 'social-network-variants' as never,
      data: {
        draft: String(draft.id),
        account: String(account.id),
        network: 'bluesky',
        label: 'Bluesky',
        text,
        linkUrl,
        status: 'approved',
        approvalHash: socialHash({ network: 'bluesky', text, linkUrl, attachments: [] }),
        idempotencyKey: `rc415-variant-${suffix}`,
      },
      overrideAccess: true,
    } as never)) as any
    variantId = String(variant.id)

    // The newsletter — deliberately left in draft (not release-ready):
    // this is the single injected channel failure.
    const email = (await payload.create({
      collection: 'email-messages' as never,
      data: {
        site: siteId,
        subject: `RC415 Newsletter ${suffix}`,
        blocks: [{ type: 'text', text: 'The composite story, in your inbox.' }],
        kind: 'bulk',
      },
      overrideAccess: true,
    } as never)) as any
    emailId = String(email.id)
    expect(email.status).toBe('draft')

    const plannedInstant = new Date().toISOString()
    const release = await createRelease(payload, {
      name: `RC415 Composite Release ${suffix}`,
      purpose: 'Coordinated article + social + newsletter distribution of the composite story',
      ownerId: world.siteA.owner.memberId,
      ownerTeam: 'Editorial & Growth',
      siteId,
      publicationId,
      campaign: `rc415-${suffix}`,
      plannedInstant,
      timeZone: 'UTC',
      labels: ['composite', 'rc4-15'],
    })
    releaseId = String(release.id)

    const bundle = await loadBundleByArticleId(payload, articleId)
    await pinArtifact(
      payload,
      releaseId,
      {
        targetType: 'article',
        targetId: articleId,
        title: `RC415 Composite Story ${suffix}`,
        canonicalUrl: linkUrl,
        pinnedRevisionId: publishedRevisionId,
        pinnedRevisionSequence: Number((bundle.article as any).currentRevisionSequence ?? 1),
        pinnedHash: 'sha256:rc415-article',
      },
      editorUserId,
    )
    await pinArtifact(
      payload,
      releaseId,
      {
        targetType: 'distribution',
        targetId: String(draft.id),
        distributionDraftId: String(draft.id),
        title: `RC415 Announcement ${suffix}`,
        pinnedHash: 'sha256:rc415-distribution',
      },
      editorUserId,
    )
    await pinArtifact(
      payload,
      releaseId,
      {
        targetType: 'newsletter',
        targetId: emailId,
        title: `RC415 Newsletter ${suffix}`,
        pinnedHash: 'sha256:rc415-newsletter',
      },
      editorUserId,
    )
    await submitReleaseForReview(payload, releaseId, editorUserId)
    const publisher = { id: String(world.siteA.owner.userId), role: 'publisher' }
    const snapshot = await evaluatePreflight(payload, releaseId, { actor: publisher })
    expect(snapshot.blockerCount).toBe(0)
    await approveRelease(payload, releaseId, publisher)
    const scheduled = (await scheduleRelease(payload, {
      releaseId,
      scheduledFor: plannedInstant,
      timeZone: 'UTC',
      actorId: editorUserId,
      idempotencyKey: `rc415-schedule-${suffix}`,
    })) as any
    scheduleMutationId = String(scheduled.lastScheduleMutationId)
    expect(scheduleMutationId).toBeTruthy()
  }, 180_000)

  it('executes to partially-failed: article and social succeed, newsletter fails visibly', async () => {
    const result = await executeRelease(payload, {
      releaseId,
      scheduleMutationId,
      actorId: String(world.siteA.editor.userId),
    })
    expect(result.status).toBe('partially-failed')
    expect(result.failedSteps.map((step) => step.artifactId)).toEqual([
      expect.stringContaining('newsletter'),
    ])

    const detail = await getReleaseDetail(payload, releaseId)
    const states = itemStates(detail)
    expect(states.article.status).toBe('succeeded')
    expect(states.article.attempts).toBe(1)
    expect(states.distribution.status).toBe('succeeded')
    expect(states.newsletter.status).toBe('failed')

    // The article stayed published on exactly the same revision —
    // the release's article step was an idempotent no-op publish,
    // not a re-publish.
    const content = (await payload.findByID({
      collection: 'content',
      id: contentId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(content.status).toBe('published')
    const bundle = await loadBundleByArticleId(payload, articleId)
    expect(idOf((bundle.article as any).latestPublishedRevision)).toBe(publishedRevisionId)

    const queueItems = await releaseQueueItems()
    expect(queueItems).toHaveLength(1)
    expect(queueItems[0].status).toBe('published')
    expect(queueItems[0].idempotency_key.startsWith(`release:${releaseId}:`)).toBe(true)
    expect(queueItems[0].idempotency_key.endsWith(`:${variantId}`)).toBe(true)
  }, 180_000)

  it('retry after fixing the channel completes the release without repeating acknowledged work', async () => {
    // Restart recovery: the partial state is durable in Postgres.
    const persisted = await getReleaseDetail(payload, releaseId)
    expect(persisted.status).toBe('partially-failed')
    expect(itemStates(persisted).newsletter.status).toBe('failed')

    // Fix the failing channel: the newsletter enters review.
    await payload.update({
      collection: 'email-messages' as never,
      id: emailId,
      data: { status: 'review' },
      overrideAccess: true,
    } as never)

    const retried = await retryRelease(payload, {
      releaseId,
      actorId: String(world.siteA.editor.userId),
    })
    expect(retried.status).toBe('completed')

    const detail = await getReleaseDetail(payload, releaseId)
    const states = itemStates(detail)
    expect(states.newsletter.status).toBe('succeeded')
    // Succeeded steps were never re-executed: the article-published
    // item ran exactly once across both runs, and so did distribution.
    expect(states.article.attempts).toBe(1)
    expect(states.distribution.attempts).toBe(1)
    expect(states.newsletter.attempts).toBe(2)

    // No duplicate publish side effect: same published revision.
    const bundle = await loadBundleByArticleId(payload, articleId)
    expect(idOf((bundle.article as any).latestPublishedRevision)).toBe(publishedRevisionId)
    const content = (await payload.findByID({
      collection: 'content',
      id: contentId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(content.status).toBe('published')

    // The acknowledged social delivery was not repeated.
    const queueItems = await releaseQueueItems()
    expect(queueItems).toHaveLength(1)
    expect(queueItems[0].status).toBe('published')

    const email = (await payload.findByID({
      collection: 'email-messages' as never,
      id: emailId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(['scheduled', 'queued', 'sending', 'sent']).toContain(email.status)

    // And the public readback still resolves with the hero attached.
    const published = await loadPublishedArticleByPath(payload, {
      siteId: world.siteA.siteId,
      path,
    })
    expect(published.heroMedia?.id).toBe(assetId)
  }, 180_000)
})
