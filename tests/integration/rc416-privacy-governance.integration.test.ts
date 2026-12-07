/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-16 Phase A — #67 Privacy & data governance: the deciding journeys,
 * against real persisted rows on real Postgres.
 *
 * Characterization note (freeze audit): the task brief named a
 * `src/modules/community/privacy.ts` surface (requestMemberPrivacyExport,
 * privacy-requests rows, erased-<id>@invalid.local anonymization, a
 * preference-center route, a privacy-maintenance sweep). None of that
 * exists in this tree. The shipped #67 surface is:
 *   - export:  GET /api/member-auth/export → exportMemberData()
 *     (src/modules/identity/member-identity.ts), schemaVersion 2, with
 *     community contributions read from the live discussion store.
 *   - erasure: POST /api/member-auth/delete (member requests
 *     deletion-pending, sessions revoked) → POST
 *     /api/admin/members/deletion (operator finalize) →
 *     finalizeMemberDeletion(): displayName 'Deleted member', email
 *     null, status 'deleted', deletedAt set, profile anonymized and
 *     made private, sessions and linked identities revoked, audit
 *     event 'member.deletion.finalized'. Contributions and audit
 *     evidence are RETAINED by design (finalize docstring), so the
 *     export-after-erase leg asserts PII exclusion, not content purge.
 *   - consent: POST /api/analytics/consent writes immutable
 *     analytics-consent-records rows; withdrawal purges the subject's
 *     analytics events and makes POST /api/analytics/collect refuse
 *     with 202 consent-required (hasCurrentAnalyticsConsent fails
 *     closed on a persisted withdraw record).
 *   - retention: the registered Payload task
 *     'analytics-retention-cleanup' (analyticsRetentionTask) deletes
 *     only expired expire-at analytics events with no retention hold;
 *     it has no dry-run mode and intentionally never removes consent
 *     records (legal/audit evidence). The sweep leg therefore proves
 *     selectivity with held and fresh control rows instead of a
 *     dry-run/apply pair.
 */
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { loadConfig } from '../../src/modules/core/config'
import { createPasskeySession } from '../../src/modules/operations/passkey-auth'
import {
  MEMBER_CSRF_COOKIE,
  MEMBER_SESSION_COOKIE,
  currentMember,
  digest,
  exportMemberData,
  opaqueToken,
} from '../../src/modules/identity/member-identity'
import { getOrCreateAttachedDiscussion } from '../../src/modules/community/service'
import { postThreadComment } from '../../src/modules/community/comment-composer'
import { analyticsRetentionTask } from '../../src/modules/analytics/tasks'
import { analyticsSubjectHash } from '../../src/modules/analytics/privacy'
import { GET as exportRoute } from '../../src/app/(frontend)/api/member-auth/export/route'
import { POST as deleteRoute } from '../../src/app/(frontend)/api/member-auth/delete/route'
import { POST as finalizeDeletionRoute } from '../../src/app/(frontend)/api/admin/members/deletion/route'
import { POST as handleConsent } from '../../src/app/(frontend)/api/analytics/consent/route'
import { POST as handleCollect } from '../../src/app/(frontend)/api/analytics/collect/route'
import { fixtureRichText } from '../helpers/fixture-rich-text'

const suffix = randomUUID().slice(0, 8)
const HOST_A = `a-${suffix}.rc416.test`
const HOST_B = `b-${suffix}.rc416.test`
const ORIGIN_A = `http://${HOST_A}`
const ORIGIN_B = `http://${HOST_B}`
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko)'

let payload: Payload
let siteA = ''
let siteB = ''
let adminCookie = ''
let savedOrigins: unknown
let savedPrivacy: unknown

const relId = (value: any): string =>
  value && typeof value === 'object' ? String(value.id) : String(value)

async function makeMember(
  label: string,
  siteId: string,
): Promise<{ memberId: string; email: string; sessionToken: string; profileId: string }> {
  // Direct fixture creation (rc321 pattern). NOTE: magic-link
  // registration deliberately never stores the email on the member row
  // ("The email address itself is intentionally not duplicated in the
  // identity record", member-identity.ts) — members who linked an
  // address carry it on the member row, so the fixture creates that
  // shape directly, with a real hashed session row.
  const email = `rc416-${label}-${suffix}@example.test`
  const member = (await payload.create({
    collection: 'members',
    data: { displayName: `RC416 ${label}`, email, status: 'active' },
    overrideAccess: true,
  } as never)) as any
  const memberId = String(member.id)
  const sessionToken = opaqueToken()
  await payload.create({
    collection: 'member-sessions',
    data: {
      member: memberId,
      tokenHash: digest(sessionToken),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      createdFrom: 'magic-link',
      lastSeenAt: new Date().toISOString(),
    },
    overrideAccess: true,
  } as never)
  await payload.create({
    collection: 'linked-identities',
    data: {
      member: memberId,
      kind: 'email-magic-link',
      providerKey: 'renegade-email',
      externalSubject: digest(email),
      verifiedAt: new Date().toISOString(),
    },
    overrideAccess: true,
  } as never)
  await payload
    .create({
      collection: 'member-site-roles',
      data: { member: memberId, site: siteId, role: 'member' },
      overrideAccess: true,
    } as never)
    .catch(() => undefined)
  const created = (await payload.create({
    collection: 'profiles',
    data: {
      member: memberId,
      displayName: `RC416 ${label}`,
      handle: `rc416${label}${suffix}`.replace(/[^a-z0-9]/g, ''),
      visibility: 'public',
      bio: `Bio of ${label}`,
    },
    overrideAccess: true,
  } as never)) as any
  return { memberId, email, sessionToken, profileId: String(created.id) }
}

/** A published article + attached discussion + one comment by the member. */
async function makeComment(siteId: string, memberId: string, marker: string): Promise<void> {
  const content = (await payload.create({
    collection: 'content',
    data: {
      site: siteId,
      contentType: 'article',
      body: fixtureRichText(),
      title: `RC416 article ${marker} ${suffix}`,
      slug: `rc416-${marker}-${suffix}-${randomUUID().slice(0, 6)}`,
      status: 'published',
      publishedAt: new Date().toISOString(),
    },
    overrideAccess: true,
  } as never)) as any
  const discussion = await getOrCreateAttachedDiscussion(payload, {
    siteId,
    attachedToCollection: 'content',
    attachedToId: String(content.id),
    title: `RC416 discussion ${marker}`,
    canonicalPath: `/articles/rc416-${marker}-${suffix}`,
  })
  await postThreadComment(payload, {
    siteId,
    threadId: String(discussion.id),
    authorId: memberId,
    body: marker,
    idempotencyKey: `rc416-comment-${marker}-${suffix}`,
  })
}

function memberDeleteRequest(sessionToken: string): Request {
  const csrf = opaqueToken()
  return new Request('http://localhost/api/member-auth/delete', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: `${MEMBER_SESSION_COOKIE}=${sessionToken}; ${MEMBER_CSRF_COOKIE}=${csrf}`,
      'x-member-csrf': csrf,
    },
  })
}

function adminFinalizeRequest(memberId: string): Request {
  return new Request('http://localhost/api/admin/members/deletion', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ memberId }),
  })
}

async function eraseMember(member: { memberId: string; sessionToken: string }): Promise<void> {
  const del = await deleteRoute(memberDeleteRequest(member.sessionToken))
  expect(del.status).toBe(200)
  const fin = await finalizeDeletionRoute(adminFinalizeRequest(member.memberId))
  expect(fin.status).toBe(200)
}

async function consentRequest(
  host: string,
  siteId: string,
  choices: Record<string, boolean>,
  cookie?: string,
): Promise<Response> {
  return handleConsent(
    new Request(`http://${host}/api/analytics/consent`, {
      method: 'POST',
      headers: {
        host,
        origin: `http://${host}`,
        'content-type': 'application/json',
        'user-agent': UA,
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify({ siteId, choices }),
    }),
  )
}

async function collectRequest(host: string, siteId: string, cookie: string, id: string) {
  return handleCollect(
    new Request(`http://${host}/api/analytics/collect`, {
      method: 'POST',
      headers: {
        host,
        origin: `http://${host}`,
        cookie,
        'content-type': 'application/json',
        'user-agent': UA,
      },
      body: JSON.stringify({
        id,
        siteId,
        eventType: 'page_view',
        path: '/rc416-privacy',
        occurredAt: new Date().toISOString(),
      }),
    }),
  )
}

const findEvents = (siteId: string, extra: any = {}) =>
  payload.find({
    collection: 'analytics-events',
    where: { and: [{ site: { equals: siteId } }, ...(extra.and ?? [])] },
    limit: 500,
    depth: 0,
    overrideAccess: true,
  } as never) as Promise<any>

beforeAll(async () => {
  payload = await getPayload({ config })

  const mkSite = async (label: string) =>
    (await payload.create({
      collection: 'sites',
      data: {
        name: `RC416 ${label} ${suffix}`,
        slug: `rc416-${label}-${suffix}`,
        lifecycle: 'active',
        communityRegistrationPolicy: 'open',
        commentReactionCodes: ['thumbs_up', 'heart', 'insightful', 'applause'],
      },
      overrideAccess: true,
    } as never)) as any
  siteA = String((await mkSite('a')).id)
  siteB = String((await mkSite('b')).id)

  const settings = (await payload.findGlobal({
    slug: 'site-settings',
    overrideAccess: true,
  })) as any
  savedOrigins = settings.canonicalOriginsBySite
  savedPrivacy = settings.privacy
  await payload.updateGlobal({
    slug: 'site-settings',
    data: {
      canonicalOriginsBySite: {
        ...((savedOrigins as Record<string, string>) ?? {}),
        [siteA]: ORIGIN_A,
        [siteB]: ORIGIN_B,
      },
      privacy: { ...((savedPrivacy as Record<string, unknown>) ?? {}), analyticsEnabled: true },
    },
    overrideAccess: true,
  } as never)

  // Administrator who may finalize deletions (rc321 pattern).
  const adminEmail = `rc416-admin-${suffix}@example.test`
  const adminUser = (await payload.create({
    collection: 'users',
    data: { email: adminEmail, role: 'administrator' },
    overrideAccess: true,
  } as never)) as any
  const adminMemberId = relId(adminUser.member)
  if (adminMemberId && adminMemberId !== 'undefined') {
    await payload
      .create({
        collection: 'member-site-roles',
        data: { member: adminMemberId, site: siteA, role: 'community-manager' },
        overrideAccess: true,
      } as never)
      .catch(() => undefined)
  }
  const session = await createPasskeySession(
    { id: String(adminUser.id), email: String(adminUser.email) },
    loadConfig().payloadSecret,
    async (sessionId, expiresAt) => {
      await (payload.db as any).pool.query(
        'INSERT INTO admin_sessions (id, user_id, expires_at) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING',
        [sessionId, adminUser.id, expiresAt],
      )
    },
  )
  adminCookie = `renegade-passkey=${session.token}`
}, 180_000)

afterAll(async () => {
  await payload
    .updateGlobal({
      slug: 'site-settings',
      data: {
        canonicalOriginsBySite: (savedOrigins as Record<string, string>) ?? {},
        privacy: (savedPrivacy as Record<string, unknown>) ?? {},
      },
      overrideAccess: true,
    } as never)
    .catch(() => undefined)
})

describe('RC4-16 #67 privacy & data governance', () => {
  let memberA: Awaited<ReturnType<typeof makeMember>>
  const markerA = `rc416-secret-comment-a-${suffix}`

  it('J67-1 export → erase → export-again excludes the erased member', async () => {
    memberA = await makeMember('a', siteA)
    // consumeMagicLink already persisted a verified linked identity for
    // this member (providerKey + externalSubject is unique).
    const preIdentities = await payload.find({
      collection: 'linked-identities',
      where: { member: { equals: memberA.memberId } },
      limit: 5,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(preIdentities.docs.length).toBeGreaterThanOrEqual(1)
    await makeComment(siteA, memberA.memberId, markerA)

    // Export through the real route, authenticated as the member.
    const exportRes = await exportRoute(
      new Request('http://localhost/api/member-auth/export', {
        headers: { cookie: `${MEMBER_SESSION_COOKIE}=${memberA.sessionToken}` },
      }),
    )
    expect(exportRes.status).toBe(200)
    const exported = (await exportRes.json()) as any
    expect(exported.schemaVersion).toBe(2)
    expect(exported.member.email).toBe(memberA.email)
    expect(exported.profile).toBeTruthy()
    expect(exported.sessions.length).toBeGreaterThanOrEqual(1)
    const commentBodies = (exported.contributions?.comments ?? []).map((row: any) =>
      String(row.body_raw ?? row.body_html ?? ''),
    )
    expect(commentBodies.some((body: string) => body.includes(markerA))).toBe(true)

    // Another member's id cannot be exported with this session.
    const foreign = await exportRoute(
      new Request(`http://localhost/api/member-auth/export?memberId=${randomUUID()}`, {
        headers: { cookie: `${MEMBER_SESSION_COOKIE}=${memberA.sessionToken}` },
      }),
    )
    expect(foreign.status).toBe(403)

    // Erase: request deletion, then operator finalize.
    await eraseMember(memberA)
    const erased = (await payload.findByID({
      collection: 'members',
      id: memberA.memberId,
      depth: 0,
      overrideAccess: true,
    })) as any
    expect(erased.status).toBe('deleted')
    expect(erased.deletedAt).toBeTruthy()
    expect(erased.displayName).toBe('Deleted member')
    expect(erased.email).toBeNull()
    const profile = (await payload.findByID({
      collection: 'profiles',
      id: memberA.profileId,
      depth: 0,
      overrideAccess: true,
    })) as any
    expect(profile.displayName).toBe('Deleted member')
    expect(profile.bio ?? '').toBe('')
    expect(profile.visibility).toBe('private')
    expect(profile.discoveryOptOut).toBe(true)
    // Sessions revoked: the old token authenticates nobody, and every
    // persisted session row carries revokedAt.
    expect(await currentMember(payload as never, memberA.sessionToken)).toBeNull()
    const sessions = await payload.find({
      collection: 'member-sessions',
      where: { member: { equals: memberA.memberId } },
      limit: 50,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(sessions.docs.length).toBeGreaterThanOrEqual(1)
    expect(sessions.docs.every((row: any) => Boolean(row.revokedAt))).toBe(true)
    const identities = await payload.find({
      collection: 'linked-identities',
      where: { member: { equals: memberA.memberId } },
      limit: 50,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(identities.docs.length).toBeGreaterThanOrEqual(1)
    expect(identities.docs.every((row: any) => Boolean(row.revokedAt))).toBe(true)

    // Export again after erase: the route refuses (no live session) and
    // the service-level export carries no PII for the erased member.
    const exportAgain = await exportRoute(
      new Request('http://localhost/api/member-auth/export', {
        headers: { cookie: `${MEMBER_SESSION_COOKIE}=${memberA.sessionToken}` },
      }),
    )
    expect(exportAgain.status).toBe(401)
    const serviceExport = (await exportMemberData(payload as never, memberA.memberId)) as any
    expect(serviceExport.member.email).toBeNull()
    expect(serviceExport.member.displayName).toBe('Deleted member')
    expect(JSON.stringify(serviceExport.member)).not.toContain(memberA.email)
    expect(JSON.stringify(serviceExport.profile ?? {})).not.toContain(memberA.email)

    // Negative ordering: finalize refuses a member who never requested
    // deletion (the real analogue of "erase while export pending" —
    // there is no privacy-request queue in this product).
    const fresh = await makeMember('fresh', siteA)
    const refused = await finalizeDeletionRoute(adminFinalizeRequest(fresh.memberId))
    expect(refused.status).toBe(409)
    const freshRow = (await payload.findByID({
      collection: 'members',
      id: fresh.memberId,
      depth: 0,
      overrideAccess: true,
    })) as any
    expect(freshRow.status).toBe('active')
    expect(freshRow.email).toBe(fresh.email)
  }, 120_000)

  it('J67-4 cross-site isolation of export, erasure and consent', async () => {
    const memberB = await makeMember('b', siteB)
    const memberA2 = await makeMember('a2', siteA)
    const markerB = `rc416-secret-comment-b-${suffix}`
    const markerA2 = `rc416-secret-comment-a2-${suffix}`
    await makeComment(siteB, memberB.memberId, markerB)
    await makeComment(siteA, memberA2.memberId, markerA2)

    const exportA2 = (await exportMemberData(payload as never, memberA2.memberId)) as any
    const bodiesA2 = JSON.stringify(exportA2.contributions ?? {})
    expect(bodiesA2).toContain(markerA2)
    expect(bodiesA2).not.toContain(markerB)
    expect(JSON.stringify(exportA2)).not.toContain(memberB.email)

    // Erasing A2 leaves B's member row completely untouched.
    await eraseMember(memberA2)
    const rowB = (await payload.findByID({
      collection: 'members',
      id: memberB.memberId,
      depth: 0,
      overrideAccess: true,
    })) as any
    expect(rowB.status).toBe('active')
    expect(rowB.displayName).not.toBe('Deleted member')
    expect(rowB.deletedAt ?? null).toBeNull()
    const exportB = (await exportMemberData(payload as never, memberB.memberId)) as any
    // Member email is field-access protected on direct reads; the export
    // service is the canonical read path for it.
    expect(exportB.member.email).toBe(memberB.email)
    expect(JSON.stringify(exportB.contributions ?? {})).toContain(markerB)

    // Consent is keyed by site + subject hash: withdrawing on site A
    // does not alter site B's consent state.
    const grantB = await consentRequest(HOST_B, siteB, {
      analytics: true,
      personalization: true,
    })
    expect(grantB.status).toBe(200)
    const cookieB = (grantB.headers.get('set-cookie') ?? '').split(';')[0]
    const grantA = await consentRequest(HOST_A, siteA, {
      analytics: true,
      personalization: true,
    })
    const cookieA = (grantA.headers.get('set-cookie') ?? '').split(';')[0]
    const withdrawA = await consentRequest(
      HOST_A,
      siteA,
      { analytics: false, personalization: false, marketing: false },
      cookieA,
    )
    expect(withdrawA.status).toBe(200)
    const refusedA = await collectRequest(HOST_A, siteA, cookieA, `rc416-xsite-a-${suffix}`)
    expect(refusedA.status).toBe(202)
    expect((await refusedA.json()).accepted).toBe(false)
    const acceptedB = await collectRequest(HOST_B, siteB, cookieB, `rc416-xsite-b-${suffix}`)
    expect(acceptedB.status).toBe(201)
  }, 120_000)

  it('J67-2 consent withdrawal stops capture and purges prior events', async () => {
    const grant = await consentRequest(HOST_A, siteA, {
      analytics: true,
      personalization: true,
    })
    expect(grant.status).toBe(200)
    const cookie = (grant.headers.get('set-cookie') ?? '').split(';')[0]
    expect(cookie).toContain('renegade-consent=')

    const secret = loadConfig().payloadSecret
    const { readConsent } = await import('../../src/modules/analytics/privacy')
    const stored = readConsent(cookie, secret)
    expect(stored).toBeTruthy()
    const subjectHash = analyticsSubjectHash(stored!, siteA, secret)

    const grants = await payload.find({
      collection: 'analytics-consent-records',
      where: {
        and: [{ site: { equals: siteA } }, { subjectHash: { equals: subjectHash } }],
      },
      sort: '-occurredAt',
      limit: 5,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(grants.docs.length).toBeGreaterThanOrEqual(1)
    expect((grants.docs[0] as any).action).toBe('grant')
    expect((grants.docs[0] as any).categories.analytics).toBe(true)

    const collected = await collectRequest(HOST_A, siteA, cookie, `rc416-j672-${suffix}`)
    expect(collected.status).toBe(201)
    const beforeWithdraw = await findEvents(siteA, {
      and: [{ anonymousHash: { equals: subjectHash } }],
    })
    expect(beforeWithdraw.docs.length).toBe(1)

    // Withdraw every non-necessary category through the real route.
    const withdraw = await consentRequest(
      HOST_A,
      siteA,
      { analytics: false, personalization: false, marketing: false },
      cookie,
    )
    expect(withdraw.status).toBe(200)
    expect((await withdraw.json()).choices.analytics).toBe(false)

    const records = await payload.find({
      collection: 'analytics-consent-records',
      where: {
        and: [{ site: { equals: siteA } }, { subjectHash: { equals: subjectHash } }],
      },
      sort: '-occurredAt',
      limit: 5,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((records.docs[0] as any).action).toBe('withdraw')

    // The withdrawal purged the subject's previously collected events.
    const afterWithdraw = await findEvents(siteA, {
      and: [{ anonymousHash: { equals: subjectHash } }],
    })
    expect(afterWithdraw.docs.length).toBe(0)

    // And capture stays stopped even for the previously granted cookie:
    // the persisted withdraw record fails hasCurrentAnalyticsConsent.
    const refused = await collectRequest(HOST_A, siteA, cookie, `rc416-j672-after-${suffix}`)
    expect(refused.status).toBe(202)
    const refusedBody = await refused.json()
    expect(refusedBody.accepted).toBe(false)
    expect(refusedBody.reason).toBe('consent-required')
    const finalCount = await findEvents(siteA, {
      and: [{ anonymousHash: { equals: subjectHash } }],
    })
    expect(finalCount.docs.length).toBe(0)
  }, 120_000)

  it('J67-3 retention sweep purges only expired, unheld analytics events', async () => {
    const now = Date.now()
    const day = 86_400_000
    const mkEvent = (label: string, data: Record<string, unknown>) =>
      payload.create({
        collection: 'analytics-events',
        data: {
          site: siteA,
          eventId: `rc416-${label}-${suffix}`,
          dedupeKey: `rc416-${label}-${suffix}`,
          eventType: 'page_view',
          occurredAt: new Date(now).toISOString(),
          receivedAt: new Date(now).toISOString(),
          schemaVersion: 1,
          consentBasis: 'necessary',
          context: { siteId: siteA },
          ...data,
        },
        overrideAccess: true,
      } as never) as Promise<any>
    const purgeable = await mkEvent('retention-purgeable', {
      retentionMode: 'expire-at',
      retentionHold: 'none',
      retentionExpiresAt: new Date(now - day).toISOString(),
    })
    const held = await mkEvent('retention-held', {
      retentionMode: 'expire-at',
      retentionHold: 'legal',
      retentionExpiresAt: new Date(now - day).toISOString(),
    })
    const fresh = await mkEvent('retention-fresh', {
      retentionMode: 'expire-at',
      retentionHold: 'none',
      retentionExpiresAt: new Date(now + day).toISOString(),
    })
    // A consent record aged far past the raw-event retention window:
    // consent evidence is intentionally excluded from the sweep.
    const consentRecord = (await payload.create({
      collection: 'analytics-consent-records',
      data: {
        site: siteA,
        subjectHash: `rc416-retention-${suffix}`,
        consentVersion: '2026-08-31',
        action: 'grant',
        categories: { necessary: true, analytics: true, personalization: false, marketing: false },
        occurredAt: new Date(now - 400 * day).toISOString(),
        source: 'browser',
      },
      overrideAccess: true,
    } as never)) as any

    const ids = [purgeable, held, fresh].map((doc) => String(doc.id))
    const countOurs = () =>
      payload.count({
        collection: 'analytics-events',
        where: { id: { in: ids } },
        overrideAccess: true,
      } as never) as Promise<any>
    expect((await countOurs()).totalDocs).toBe(3)

    const handler = (
      analyticsRetentionTask as unknown as {
        handler: (args: unknown) => Promise<{ output: { deleted: number } }>
      }
    ).handler
    const result = await handler({ input: {}, req: { payload } })
    expect(result.output.deleted).toBeGreaterThanOrEqual(1)

    expect((await countOurs()).totalDocs).toBe(2)
    const remaining = await payload.find({
      collection: 'analytics-events',
      where: { id: { in: ids } },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(remaining.docs.map((doc: any) => String(doc.id)).sort()).toEqual(
      [String(held.id), String(fresh.id)].sort(),
    )
    const consentSurvivor = await payload
      .findByID({
        collection: 'analytics-consent-records',
        id: String(consentRecord.id),
        depth: 0,
        overrideAccess: true,
      } as never)
      .catch(() => null)
    expect(consentSurvivor).toBeTruthy()
  }, 120_000)

  it('J67-5 audit completeness for export, deletion and consent', async () => {
    // There is no security-events collection in this product; identity
    // audit lives in identity-audit-events and consent evidence in
    // analytics-consent-records. Export itself writes no audit row (it
    // is a read); the lifecycle transitions around it do.
    const audit = await payload.find({
      collection: 'identity-audit-events',
      where: { member: { equals: memberA.memberId } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    } as never)
    const events = audit.docs.map((doc: any) => String(doc.event))
    expect(events).toContain('member.state.deletion-pending')
    expect(events).toContain('member.deletion.finalized')

    // The exported payload itself carried the member's audit history.
    const serviceExport = (await exportMemberData(payload as never, memberA.memberId)) as any
    expect(
      (serviceExport.auditEvents ?? []).some(
        (row: any) => row.event === 'member.deletion.finalized',
      ),
    ).toBe(true)

    // Consent audit: the J67-2 subject has grant + withdraw evidence.
    const consentRecords = await payload.find({
      collection: 'analytics-consent-records',
      where: { site: { equals: siteA } },
      limit: 500,
      depth: 0,
      overrideAccess: true,
    } as never)
    const actions = consentRecords.docs.map((doc: any) => String(doc.action))
    expect(actions).toContain('grant')
    expect(actions).toContain('withdraw')
  }, 120_000)
})
