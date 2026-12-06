/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-15 — community + offline composites: the first route-level
 * coverage of /api/community/{join,posts,moderation} and
 * /api/admin/editorial/offline.
 *
 * Part A — community join → post → moderate, entirely over HTTP:
 * a brand-new member (real magic-link machinery) joins site A through
 * POST /api/community/join, posts into the site's forum thread through
 * POST /api/community/posts (and reads it back through that route's
 * own GET), a second member reports the post through
 * POST /api/community/reports — the route whose ingestion creates the
 * moderation case — and staff (real passkey session) execute a
 * 'remove' decision through POST /api/community/moderation. The
 * post's persisted moderated state and the member-facing read both
 * reflect the decision.
 *
 * Part B — offline authoring sync, entirely over HTTP: staff register
 * an offline draft through POST /api/admin/editorial/offline, the
 * server draft moves underneath it (a normal editorial save), submit
 * with an idempotency key lands 'conflicted' and overwrites nothing,
 * replaying the same key returns the recorded outcome without
 * applying twice, and resolve with strategy 'keep-mine' lands the
 * offline document as a draft revision — sync never publishes. A
 * clean-path register+submit on a second article lands without
 * conflict. (Service semantics modeled on rc317's offline block;
 * every step here goes through the route handler.)
 *
 * Request/response shapes are taken from the route files themselves:
 * join/reports/moderation resolve the site from the Host header
 * (publicSiteForHost) and require a same-origin Origin header plus
 * the member CSRF double-submit pair (renegade-member-csrf cookie +
 * x-member-csrf header); posts resolves its site from the Host header
 * against the body's siteId; moderation requires caseId, action,
 * targetType, targetId and reason, and its case is the one the
 * report ingestion created for that exact target.
 */
import { randomUUID } from 'node:crypto'

import { NextRequest } from 'next/server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import {
  GET as joinGetRoute,
  POST as joinRoute,
} from '../../src/app/(frontend)/api/community/join/route'
import {
  GET as postsGetRoute,
  POST as postsRoute,
} from '../../src/app/(frontend)/api/community/posts/route'
import { POST as reportsRoute } from '../../src/app/(frontend)/api/community/reports/route'
import {
  GET as moderationGetRoute,
  POST as moderationRoute,
} from '../../src/app/(frontend)/api/community/moderation/route'
import { POST as offlineRoute } from '../../src/app/(frontend)/api/admin/editorial/offline/route'
import {
  createEditorialArticle,
  loadBundleByArticleId,
  saveEditorialDraft,
} from '../../src/modules/editorial/persistence'
import { importMarkdownToRichText } from '../../src/modules/editorial/markdown'
import {
  consumeMagicLink,
  issueMagicLink,
  MEMBER_SESSION_COOKIE,
} from '../../src/modules/identity/member-identity'
import {
  buildRc2World,
  operatorSession,
  teardownRc2World,
  type Rc2World,
} from '../fixtures/rc2-world'

let payload: Payload
let world: Rc2World
const suffix = randomUUID().slice(0, 8)
const csrfToken = `rc415-csrf-${suffix}`

const idOf = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object' && 'id' in value) return String((value as any).id)
  return String(value ?? '')
}

interface MemberSession {
  memberId: string
  cookie: string
}

/** A real member identity: magic link issued and consumed through production machinery. */
async function makeMemberSession(label: string): Promise<MemberSession> {
  const email = `rc415-${label}-${suffix}@example.test`
  const issued = await issueMagicLink(payload as any, email)
  if (!issued.token) throw new Error(`Magic link not issued for ${label}`)
  const consumed = await consumeMagicLink(payload as any, issued.token)
  if (!consumed?.sessionToken) throw new Error(`Magic link not consumed for ${label}`)
  return {
    memberId: String(consumed.memberId),
    cookie: `${MEMBER_SESSION_COOKIE}=${consumed.sessionToken}; renegade-member-csrf=${csrfToken}`,
  }
}

function communityHeaders(cookie: string): Record<string, string> {
  return {
    host: world.siteA.host,
    origin: world.siteA.origin,
    cookie,
    'x-member-csrf': csrfToken,
    'content-type': 'application/json',
  }
}

function jsonPost(url: string, cookie: string, body: Record<string, unknown>) {
  return new Request(url, {
    method: 'POST',
    headers: communityHeaders(cookie),
    body: JSON.stringify(body),
  })
}

let joiner: MemberSession
let reporter: MemberSession
let staffCookie = ''
let staffCsrfCookie = ''
let ownerCookie = ''
let discussionId = ''
let postId = ''
let postBody = ''
let caseId = ''

beforeAll(async () => {
  payload = await getPayload({ config })
  world = await buildRc2World(payload)
  discussionId = String(world.siteA.discussionId ?? '')
  joiner = await makeMemberSession('joiner')
  reporter = await makeMemberSession('reporter')
  const adminSession = await operatorSession(payload, world.siteA.admin)
  staffCookie = adminSession.get('cookie') ?? ''
  staffCsrfCookie = `${staffCookie}; renegade-member-csrf=${csrfToken}`
  const ownerSession = await operatorSession(payload, world.siteA.owner)
  ownerCookie = ownerSession.get('cookie') ?? ''
}, 240_000)

afterAll(async () => {
  if (payload && world) await teardownRc2World(payload, world)
  await payload?.db.destroy?.()
})

describe('RC4-15 Part A: community join → post → moderate over HTTP', () => {
  it('join: POST /api/community/join provisions the member’s standing on site A', async () => {
    expect(discussionId).toBeTruthy()
    const response = await joinRoute(
      jsonPost(`${world.siteA.origin}/api/community/join`, joiner.cookie, {
        siteId: world.siteA.siteId,
      }),
    )
    expect(response.status, await response.clone().text()).toBe(201)
    const body = await response.json()
    expect(body.joined).toBe(true)
    expect(body.created).toBe(true)
    expect(body.standing.siteId).toBe(world.siteA.siteId)
    expect(body.standing.role).toBe('member')

    // Membership persisted as the per-site standing row.
    const standing = await payload.find({
      collection: 'member-site-roles',
      where: {
        and: [{ site: { equals: world.siteA.siteId } }, { member: { equals: joiner.memberId } }],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((standing as any).docs).toHaveLength(1)
    expect((standing as any).docs[0].role).toBe('member')
    expect(String((standing as any).docs[0].id)).toBe(String(body.standing.id))

    // The route's own GET now reports the member as joined.
    const readbackResponse = await joinGetRoute(
      new Request(`${world.siteA.origin}/api/community/join`, {
        headers: { host: world.siteA.host, cookie: joiner.cookie },
      }),
    )
    expect(readbackResponse.status).toBe(200)
    const readback = await readbackResponse.json()
    expect(readback.joined).toBe(true)
    expect(readback.standing.id).toBe(body.standing.id)
  }, 120_000)

  it('post: POST /api/community/posts creates a reply that the route’s GET returns', async () => {
    postBody = `RC415 community post ${suffix} — hello from the new member.`
    const response = await postsRoute(
      jsonPost(`${world.siteA.origin}/api/community/posts`, joiner.cookie, {
        siteId: world.siteA.siteId,
        discussionId,
        body: postBody,
      }),
    )
    expect(response.status, await response.clone().text()).toBe(201)
    const body = await response.json()
    postId = String(body.post.id)
    expect(postId).toBeTruthy()
    expect(body.post.body).toContain(postBody)

    const persisted = (await payload.findByID({
      collection: 'discussion-posts',
      id: postId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(String(persisted.body)).toContain(postBody)
    expect(persisted.status).toBe('published')
    expect(persisted.moderationState).toBe('clear')
    expect(idOf(persisted.authorMember)).toBe(joiner.memberId)

    // Visible per the route's own GET, as the author.
    const read = await postsGetRoute(
      new Request(
        `${world.siteA.origin}/api/community/posts?siteId=${world.siteA.siteId}&discussionId=${discussionId}`,
        { headers: { host: world.siteA.host, cookie: joiner.cookie } },
      ),
    )
    expect(read.status, await read.clone().text()).toBe(200)
    const page = await read.json()
    const visible = (page.posts as any[]).find((entry) => String(entry.id) === postId)
    expect(visible).toBeTruthy()
    expect(String(visible.body)).toContain(postBody)
  }, 120_000)

  it('moderate: a second member’s report opens the case and staff remove the post over HTTP', async () => {
    const report = await reportsRoute(
      jsonPost(`${world.siteA.origin}/api/community/reports`, reporter.cookie, {
        siteId: world.siteA.siteId,
        targetType: 'post',
        targetId: postId,
        reason: `RC415 report ${suffix}: spam`,
      }),
    )
    expect(report.status, await report.clone().text()).toBe(201)
    const reportBody = await report.json()
    expect(reportBody.success).toBe(true)
    expect(reportBody.reportId).toBeTruthy()
    caseId = String(reportBody.caseId)
    expect(caseId).toBeTruthy()

    const decision = await moderationRoute(
      jsonPost(`${world.siteA.origin}/api/community/moderation`, staffCsrfCookie, {
        siteId: world.siteA.siteId,
        caseId,
        action: 'remove',
        targetType: 'post',
        targetId: postId,
        reason: `RC415 moderation ${suffix}: confirmed spam`,
      }),
    )
    expect(decision.status, await decision.clone().text()).toBe(200)
    const decisionBody = await decision.json()
    expect(decisionBody.success).toBe(true)
    expect(decisionBody.actionId).toBeTruthy()
    expect(decisionBody.scope).toBe('object')

    // The moderated state persisted on the post itself.
    const moderated = (await payload.findByID({
      collection: 'discussion-posts',
      id: postId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(moderated.status).toBe('removed')
    expect(moderated.moderationState).toBe('removed')

    // Staff can read the decision back through the moderation GET.
    const queue = await moderationGetRoute(
      new Request(`${world.siteA.origin}/api/community/moderation`, {
        headers: { host: world.siteA.host, cookie: staffCsrfCookie },
      }),
    )
    expect(queue.status, await queue.clone().text()).toBe(200)
    const queueBody = await queue.json()
    const recorded = (queueBody.actions as any[]).find(
      (entry) => String(entry.id) === String(decisionBody.actionId),
    )
    expect(recorded).toBeTruthy()
    expect(recorded.action).toBe('remove')
    expect(String(recorded.targetId)).toBe(postId)

    // The member-facing read no longer returns the removed post.
    const read = await postsGetRoute(
      new Request(
        `${world.siteA.origin}/api/community/posts?siteId=${world.siteA.siteId}&discussionId=${discussionId}`,
        { headers: { host: world.siteA.host, cookie: joiner.cookie } },
      ),
    )
    expect(read.status).toBe(200)
    const page = await read.json()
    expect((page.posts as any[]).map((entry) => String(entry.id))).not.toContain(postId)
  }, 120_000)
})

describe('RC4-15 Part B: offline authoring sync over HTTP', () => {
  const offlineCall = async (body: Record<string, unknown>) => {
    const response = await offlineRoute(
      new NextRequest('http://localhost/api/admin/editorial/offline', {
        method: 'POST',
        headers: { cookie: ownerCookie, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
    return { status: response.status, body: (await response.json()) as any }
  }

  const createArticle = async (slug: string, markdown: string) => {
    const bundle = await createEditorialArticle(payload, {
      siteId: world.siteA.siteId,
      publicationId: world.siteA.blogPublicationId,
      title: `RC415 ${slug}`,
      slug,
      canonicalPath: `/articles/${slug}`,
      summary: 'RC4-15 offline composite article.',
      sourceMarkdown: markdown,
      actor: { id: String(world.siteA.owner.userId), role: 'author' },
      actorUserId: String(world.siteA.owner.userId),
    })
    return {
      articleId: String(bundle.article.id),
      revisionId: idOf((bundle.article as any).currentRevision),
    }
  }

  it('conflict journey: register → server moves → submit conflicted → replay → keep-mine lands as a draft', async () => {
    const slug = `rc415-offline-${suffix}`
    const { articleId, revisionId } = await createArticle(
      slug,
      ['# Offline composite', '', 'Server base paragraph.'].join('\n'),
    )

    // Register the document authored "offline" against the current base.
    const offlineDocument = importMarkdownToRichText(
      [
        '# Offline composite',
        '',
        'Server base paragraph.',
        '',
        'Offline addition from the train.',
      ].join('\n'),
    ).document
    const registered = await offlineCall({
      action: 'register',
      articleId,
      deviceId: `rc415-device-${suffix}`,
      document: offlineDocument,
    })
    expect(registered.status, JSON.stringify(registered.body)).toBe(200)
    expect(registered.body.ok).toBe(true)
    const draftId = String(registered.body.draft.id)
    expect(draftId).toBeTruthy()
    expect(registered.body.draft.status).toBe('local-only')
    expect(registered.body.draft.baseRevisionId).toBe(revisionId)

    // The server draft moves while the editor is offline (a normal save).
    const serverDocument = importMarkdownToRichText(
      ['# Offline composite', '', 'Server base paragraph, edited at the desk.'].join('\n'),
    ).document
    await saveEditorialDraft(payload, {
      articleId,
      actor: { id: String(world.siteA.editor.userId), role: 'editor' },
      document: serverDocument,
      baseRevisionId: revisionId,
      mutationId: `rc415-desk-edit-${suffix}`,
    })
    const moved = await loadBundleByArticleId(payload, articleId)
    const serverRevisionId = idOf((moved.article as any).currentRevision)
    expect(serverRevisionId).not.toBe(revisionId)
    const revisionCountAfterMove = (moved as any).revisions.length

    // Submit with an idempotency key: conflicted, server NOT overwritten.
    const submitKey = `rc415-off-submit-${suffix}`
    const conflicted = await offlineCall({
      action: 'submit',
      draftId,
      mutationType: 'save-draft',
      idempotencyKey: submitKey,
    })
    expect(conflicted.status, JSON.stringify(conflicted.body)).toBe(200)
    expect(conflicted.body.ok).toBe(true)
    expect(conflicted.body.mutation.status).toBe('conflicted')
    const afterConflict = await loadBundleByArticleId(payload, articleId)
    expect(idOf((afterConflict.article as any).currentRevision)).toBe(serverRevisionId)
    expect((afterConflict.article as any).document.plainTextProjection).toContain(
      'edited at the desk',
    )
    expect((afterConflict.article as any).document.plainTextProjection).not.toContain(
      'Offline addition',
    )

    // Replay with the same key: the recorded outcome returns, nothing
    // applies twice (same mutation id, same head revision, no new revision).
    const replay = await offlineCall({
      action: 'submit',
      draftId,
      mutationType: 'save-draft',
      idempotencyKey: submitKey,
    })
    expect(replay.status, JSON.stringify(replay.body)).toBe(200)
    expect(replay.body.mutation.id).toBe(conflicted.body.mutation.id)
    expect(replay.body.mutation.status).toBe('conflicted')
    const afterReplay = await loadBundleByArticleId(payload, articleId)
    expect(idOf((afterReplay.article as any).currentRevision)).toBe(serverRevisionId)
    expect((afterReplay as any).revisions.length).toBe(revisionCountAfterMove)

    // Resolve keep-mine: the offline document lands as a draft revision.
    const resolved = await offlineCall({
      action: 'resolve',
      draftId,
      strategy: 'keep-mine',
      idempotencyKey: `rc415-off-resolve-${suffix}`,
    })
    expect(resolved.status, JSON.stringify(resolved.body)).toBe(200)
    expect(resolved.body.mutation.status).toBe('accepted')
    expect(resolved.body.mutation.mutationType).toBe('resolve-conflict')
    const afterResolve = await loadBundleByArticleId(payload, articleId)
    expect(idOf((afterResolve.article as any).currentRevision)).not.toBe(serverRevisionId)
    expect((afterResolve.article as any).document.plainTextProjection).toContain(
      'Offline addition from the train.',
    )
    // Sync never publishes.
    expect((afterResolve.article as any).latestPublishedRevision ?? null).toBeNull()
    expect(String(afterResolve.content.status)).toBe('draft')

    // The draft itself now reads back as submitted, through the route.
    const fetched = await offlineCall({ action: 'get', draftId })
    expect(fetched.status, JSON.stringify(fetched.body)).toBe(200)
    expect(fetched.body.draft.status).toBe('submitted')
  }, 180_000)

  it('clean path: register + submit on a second article lands without conflict and never publishes', async () => {
    const slug = `rc415-offline-clean-${suffix}`
    const { articleId } = await createArticle(
      slug,
      ['# Offline clean', '', 'Base text.'].join('\n'),
    )
    const localDocument = importMarkdownToRichText(
      ['# Offline clean', '', 'Base text, extended offline.'].join('\n'),
    ).document
    const registered = await offlineCall({
      action: 'register',
      articleId,
      deviceId: `rc415-device-clean-${suffix}`,
      document: localDocument,
    })
    expect(registered.status, JSON.stringify(registered.body)).toBe(200)
    const draftId = String(registered.body.draft.id)

    const submitted = await offlineCall({
      action: 'submit',
      draftId,
      mutationType: 'save-draft',
      idempotencyKey: `rc415-clean-submit-${suffix}`,
    })
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200)
    expect(submitted.body.mutation.status).toBe('accepted')

    const after = await loadBundleByArticleId(payload, articleId)
    expect((after.article as any).document.plainTextProjection).toContain('extended offline.')
    expect((after.article as any).latestPublishedRevision ?? null).toBeNull()
    expect(String(after.content.status)).toBe('draft')
  }, 180_000)
})
