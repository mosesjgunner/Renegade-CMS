/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from 'node:crypto'

import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { fixtureRichText } from '../helpers/fixture-rich-text'
import { loadConfig } from '../../src/modules/core/config'
import {
  consumeMagicLink,
  issueMagicLink,
  memberSessionCookie,
  MEMBER_SESSION_COOKIE,
  revokeMemberSession,
} from '../../src/modules/identity/member-identity'
import { createPasskeySession } from '../../src/modules/operations/passkey-auth'
import { registeredPayloadDomains } from '../../src/modules/payload-domains'
import {
  gatePayloadRegistrations,
  OPTIONAL_MODULES,
  parseEnabledModules,
} from '../../src/modules/module-registry'
import { createForumThread, resolveCommunityActor } from '../../src/modules/community/service'
import { joinSite } from '../../src/modules/community/site-standing'
import { POST as previewRoute } from '../../src/app/(frontend)/api/admin/content/preview/route'
import { GET as workflowQueuesRoute } from '../../src/app/(frontend)/api/admin/workflow/queues/route'
import { GET as memberSessionsRoute } from '../../src/app/(frontend)/api/member-auth/sessions/route'

/**
 * V1-HARD-01 (Worker B) — HC-03 tenant isolation, HC-04 denial
 * equivalence, HC-05 module gating sweeps (HARD-00 control ledger).
 *
 * Two sites (A and B) each hold a published article under the SAME
 * slug, so every cross-site attempt below uses the victim site's own
 * identifier space — an attacker who knows site A's slug/id scheme
 * gains nothing on site B.
 *
 * Principals:
 *  (1) unauthenticated
 *  (2) ordinary member of site A only (magic-link member session)
 *  (3) staff of site A (passkey session; canonical member holds a
 *      'contributor' member-site-roles grant on site A only)
 *  (4) installation/global owner (passkey session, role 'owner', no
 *      linked member — the legacy installation-owner fallback in
 *      operator-grants.ts)
 *  (5) revoked identities: a member whose session was revoked after
 *      issuance, a member disabled after session issuance, and a
 *      staff user whose admin_sessions row was revoked after issuance.
 *
 * Surfaces exercised (all real routes / the real Payload access layer):
 *  - Payload local API on the `content` collection with
 *    overrideAccess:false and a real `user` — this is the access layer
 *    Payload's REST/admin surface enforces (tenantReadAccess /
 *    tenantUpdateAccess / tenantCreateAccess in Publishing.ts, backed
 *    by operator-grants.ts).
 *  - POST /api/admin/content/preview (staff admin direct API).
 *  - GET  /api/admin/workflow/queues?siteId=… (the queued-work /
 *    workflow job entry point exposed to staff).
 *  - Community service write path (createForumThread) for the member
 *    principal — the member-facing write surface.
 *  - GET  /api/member-auth/sessions for revoked/disabled member
 *    sessions (denial-equivalence reference: UX-03).
 *
 * DOCUMENTED SKIPS (never faked):
 *  - Preview-token redemption (`/preview/article/[token]`) is a React
 *    server component, not a route handler; it cannot be invoked in
 *    this harness. The token-MINTING route is exercised instead.
 *  - Direct cross-site execution of a queued job (payload.jobs.run)
 *    has no principal: jobs execute system-side with overrideAccess by
 *    design. The staff-facing queue entry point above is exercised;
 *    job execution itself is NOT RUN here.
 *  - HC-05 route-level leg (a disabled module's HTTP route returning
 *    404) is NOT RUN in this harness: scripts/run-integration.mjs pins
 *    RENEGADE_MODULES=all, so no module is disabled in the booted
 *    config. The registry-level gating proof (the exact function
 *    payload.config.ts composes at boot) is exercised instead, plus a
 *    positive control that the booted harness really has the module.
 *  - Member posting-standing enforcement is currently OFF by owner
 *    decision (src/modules/community/site-standing.ts:
 *    enforcementEnabled is false; the flip is the owner's separate
 *    call). The member cross-site write case below asserts the
 *    HARD-01 expected rule (denial); it doubles as the detector for
 *    that flip. See the findings note.
 *
 * Origins come from the site-settings global (canonicalOriginsBySite),
 * registered for both fixture sites in beforeAll and restored in
 * afterAll — never hard-coded production hosts.
 */

const RUN = randomUUID().slice(0, 8)
const SHARED_SLUG = `hard01-shared-${RUN}`
const B_TITLE = `Site B secret draft-title ${RUN}`

let payload: Payload
let siteAId = ''
let siteBId = ''
let originA = ''
let originB = ''
let contentAId = ''
let contentBId = ''
let draftBId = ''
let forumAId = ''
let forumBId = ''

let memberAId = ''
let memberAToken = ''
let revokedMemberToken = ''
let disabledMemberToken = ''

let staffAUser: any
let staffAToken = ''
let ownerUser: any
let ownerToken = ''
let revokedStaffToken = ''

let originalOrigins: Record<string, unknown> = {}

async function magicMember(email: string): Promise<{ memberId: string; token: string }> {
  const issued = await issueMagicLink(payload as never, email)
  const consumed = await consumeMagicLink(payload as never, issued.token!)
  return { memberId: consumed!.memberId, token: consumed!.sessionToken }
}

async function passkeySessionFor(user: any): Promise<string> {
  const session = await createPasskeySession(
    { id: String(user.id), email: String(user.email) },
    loadConfig().payloadSecret,
    async (id, expires) => {
      await (payload.db as any).pool.query(
        'INSERT INTO admin_sessions(id,user_id,expires_at) VALUES ($1,$2,$3)',
        [id, user.id, expires],
      )
    },
  )
  return session.token
}

async function makeStaffUser(
  email: string,
  role: string,
  memberId?: string,
  extra?: Record<string, unknown>,
): Promise<any> {
  const user = await payload.create({
    collection: 'users',
    data: {
      email,
      role,
      ...(memberId ? { member: memberId } : {}),
      ...extra,
    } as never,
    context: { skipEnrollmentToken: true, seeding: true },
    overrideAccess: true,
  })
  return payload.findByID({ collection: 'users', id: user.id, depth: 0, overrideAccess: true })
}

async function makeContent(
  siteId: string,
  title: string,
  status: 'published' | 'draft',
  slug: string = SHARED_SLUG,
) {
  const doc = await payload.create({
    collection: 'content',
    data: {
      site: siteId,
      contentType: 'article',
      body: fixtureRichText(),
      title,
      slug,
      status,
      ...(status === 'published' ? { publishedAt: new Date().toISOString() } : {}),
    },
    overrideAccess: true,
  } as never)
  return String(doc.id)
}

/**
 * The preview route needs the article-family companion with a current
 * revision. Creating an article content doc auto-creates that companion
 * (articleKey `content:<id>`) with its first revision, so this asserts the
 * fixture is preview-ready instead of building a parallel record (a manual
 * create is rejected: the companion's content relationship is unique).
 */
async function makePreviewable(contentId: string) {
  const found = await payload.find({
    collection: 'article-family-content',
    where: { content: { equals: contentId } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const article = found.docs[0] as { currentRevision?: unknown } | undefined
  if (!article?.currentRevision)
    throw new Error(`fixture companion with a current revision missing for ${contentId}`)
}

type AccessErrorShape = { name: string; status: number } | null

async function captureError(fn: () => Promise<unknown>): Promise<AccessErrorShape> {
  try {
    await fn()
    return null
  } catch (error: any) {
    return { name: String(error?.name ?? 'Error'), status: Number(error?.status ?? 0) }
  }
}

const readAs = (user: any, id: string) =>
  payload.findByID({
    collection: 'content',
    id,
    depth: 0,
    overrideAccess: false,
    ...(user ? { user } : {}),
  } as never)

beforeAll(async () => {
  payload = await getPayload({ config })

  const siteA = await payload.create({
    collection: 'sites',
    data: { name: `HARD01 Site A ${RUN}`, slug: `hard01-a-${RUN}`, lifecycle: 'active' } as never,
    overrideAccess: true,
  })
  siteAId = String(siteA.id)
  const siteB = await payload.create({
    collection: 'sites',
    data: { name: `HARD01 Site B ${RUN}`, slug: `hard01-b-${RUN}`, lifecycle: 'active' } as never,
    overrideAccess: true,
  })
  siteBId = String(siteB.id)

  // Origins from config: register both fixture sites' canonical origins.
  originA = `https://hard01a-${RUN}.example.test`
  originB = `https://hard01b-${RUN}.example.test`
  const settings = await payload.findGlobal({ slug: 'site-settings', overrideAccess: true })
  originalOrigins = (settings.canonicalOriginsBySite as Record<string, unknown>) ?? {}
  await payload.updateGlobal({
    slug: 'site-settings',
    data: {
      canonicalOriginsBySite: { ...originalOrigins, [siteAId]: originA, [siteBId]: originB },
    },
    overrideAccess: true,
  })

  // Same slug on both sites; distinct titles so leakage is visible.
  contentAId = await makeContent(siteAId, `Site A article ${RUN}`, 'published')
  contentBId = await makeContent(siteBId, B_TITLE, 'published')
  // The draft needs its own slug: canonical paths are unique per site
  // regardless of status, so it cannot share the published article's slug
  // on the same site (the overlap under test is across sites, not within).
  draftBId = await makeContent(siteBId, `Site B draft ${RUN}`, 'draft', `${SHARED_SLUG}-draft`)
  await makePreviewable(contentAId)
  await makePreviewable(contentBId)

  // Forums on both sites for the member write surface.
  for (const [siteId, setForum] of [
    [siteAId, (id: string) => (forumAId = id)],
    [siteBId, (id: string) => (forumBId = id)],
  ] as const) {
    const section = await payload.create({
      collection: 'forum-sections',
      data: { site: siteId, name: `HARD01 Section ${RUN}`, slug: `hard01-sec-${RUN}` },
      overrideAccess: true,
    } as never)
    const forum = await payload.create({
      collection: 'forums',
      data: {
        site: siteId,
        section: section.id,
        name: `HARD01 Forum ${RUN}`,
        slug: `hard01-forum-${RUN}`,
      },
      overrideAccess: true,
    } as never)
    setForum(String(forum.id))
  }

  // (2) Ordinary member of site A only.
  const memberA = await magicMember(`hard01-member-a-${RUN}@example.test`)
  memberAId = memberA.memberId
  memberAToken = memberA.token
  await joinSite(payload, siteAId, memberAId)

  // (5a) Member whose session is revoked after issuance.
  const revoked = await magicMember(`hard01-revoked-${RUN}@example.test`)
  revokedMemberToken = revoked.token
  await revokeMemberSession(payload as never, revoked.token)

  // (5b) Member suspended after session issuance (canonical lifecycle
  // state; the legacy 'disabled' label exists only in memberMayAuthenticate's
  // pre-COMM-01 mapping and is not a members.status option).
  const disabled = await magicMember(`hard01-disabled-${RUN}@example.test`)
  disabledMemberToken = disabled.token
  await payload.update({
    collection: 'members',
    id: disabled.memberId,
    data: { status: 'suspended' } as never,
    overrideAccess: true,
  })

  // (3) Staff of site A: canonical member + contributor grant on A only.
  const staffMember = await payload.create({
    collection: 'members',
    data: {
      displayName: 'HARD01 Staff A',
      email: `hard01-staff-a-${RUN}@example.test`,
      status: 'active',
    } as never,
    overrideAccess: true,
  })
  await payload.create({
    collection: 'member-site-roles',
    data: { member: staffMember.id, site: siteAId, role: 'contributor' },
    overrideAccess: true,
  } as never)
  staffAUser = await makeStaffUser(
    `hard01-staff-a-${RUN}@example.test`,
    'staff',
    String(staffMember.id),
  )
  staffAToken = await passkeySessionFor(staffAUser)

  // (4) Global owner: no linked member (installation-owner fallback).
  // The installation owner's real shape carries isGlobalOwner: true (set by
  // the installer; Users.isGlobalOwner). A bare role:'owner' record without
  // the flag is deliberately NOT global in the grant resolver.
  ownerUser = await makeStaffUser(`hard01-owner-${RUN}@example.test`, 'owner', undefined, {
    isGlobalOwner: true,
  })
  ownerToken = await passkeySessionFor(ownerUser)

  // (5c) Staff whose admin session is revoked after issuance.
  const revokedStaffUser = await makeStaffUser(`hard01-revoked-staff-${RUN}@example.test`, 'staff')
  revokedStaffToken = await passkeySessionFor(revokedStaffUser)
  await (payload.db as any).pool.query(
    'UPDATE admin_sessions SET revoked_at = now() WHERE user_id = $1',
    [revokedStaffUser.id],
  )
}, 180_000)

afterAll(async () => {
  try {
    await payload.updateGlobal({
      slug: 'site-settings',
      data: { canonicalOriginsBySite: originalOrigins },
      overrideAccess: true,
    })
  } catch {
    // Fixture cleanup only; a failure here does not change any result.
  }
})

describe('HC-03/HC-04 Payload access layer on content (same slug, two sites)', () => {
  it('unauthenticated: no read of either site\u2019s content, by id or by slug', async () => {
    // tenantReadAccess returns boolean false for anonymous callers, so
    // Payload answers Forbidden rather than the Where-driven NotFound a
    // signed-in but unauthorized staff user gets; either way no read.
    const denied = await captureError(() => readAs(null, contentBId))
    expect(denied).not.toBeNull()
    expect([403, 404]).toContain(denied!.status)
    // The list path is refused outright (boolean-false access throws
    // Forbidden); an anonymous caller cannot enumerate either site's
    // content through this surface at all.
    const bySlug = await captureError(() =>
      payload.find({
        collection: 'content',
        where: { slug: { equals: SHARED_SLUG } },
        depth: 0,
        overrideAccess: false,
      } as never),
    )
    expect(bySlug).toEqual({ name: 'Forbidden', status: 403 })
  })

  it('staff of site A: reads site A, is denied site B by id and by slug query', async () => {
    const own = await readAs(staffAUser, contentAId)
    expect(String((own as any).id)).toBe(contentAId)

    expect(await captureError(() => readAs(staffAUser, contentBId))).toEqual({
      name: 'NotFound',
      status: 404,
    })
    expect(await captureError(() => readAs(staffAUser, draftBId))).toEqual({
      name: 'NotFound',
      status: 404,
    })

    const bySlug = await payload.find({
      collection: 'content',
      where: { slug: { equals: SHARED_SLUG } },
      depth: 0,
      overrideAccess: false,
      user: staffAUser,
    } as never)
    expect(bySlug.docs.map((doc: any) => String(doc.id))).toEqual([contentAId])
  })

  it('HC-04: staff A denial for site B is indistinguishable from a nonexistent object', async () => {
    const forbidden = await captureError(() => readAs(staffAUser, contentBId))
    const missing = await captureError(() => readAs(staffAUser, randomUUID()))
    expect(forbidden).not.toBeNull()
    expect(forbidden).toEqual(missing)
  })

  it('staff of site A: cross-site write is denied and site B state is unchanged', async () => {
    const before = await payload.findByID({
      collection: 'content',
      id: contentBId,
      depth: 0,
      overrideAccess: true,
    })
    const updateError = await captureError(() =>
      payload.update({
        collection: 'content',
        id: contentBId,
        data: { title: `PWNED ${RUN}` },
        overrideAccess: false,
        user: staffAUser,
      } as never),
    )
    expect(updateError).not.toBeNull()
    // Denial equivalence also holds on the write path.
    const missingError = await captureError(() =>
      payload.update({
        collection: 'content',
        id: randomUUID(),
        data: { title: `PWNED ${RUN}` },
        overrideAccess: false,
        user: staffAUser,
      } as never),
    )
    expect(updateError).toEqual(missingError)

    const createError = await captureError(() =>
      payload.create({
        collection: 'content',
        data: {
          site: siteBId,
          contentType: 'article',
          body: fixtureRichText(),
          title: `Injected ${RUN}`,
          slug: `hard01-injected-${RUN}`,
          status: 'draft',
        },
        overrideAccess: false,
        user: staffAUser,
      } as never),
    )
    expect(createError).not.toBeNull()

    const after = await payload.findByID({
      collection: 'content',
      id: contentBId,
      depth: 0,
      overrideAccess: true,
    })
    expect((after as any).title).toBe((before as any).title)
    const injected = await payload.find({
      collection: 'content',
      where: { slug: { equals: `hard01-injected-${RUN}` } },
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(injected.docs).toHaveLength(0)
  })

  it('positive control: the global owner reads both sites\u2019 content', async () => {
    expect(String(((await readAs(ownerUser, contentAId)) as any).id)).toBe(contentAId)
    expect(String(((await readAs(ownerUser, contentBId)) as any).id)).toBe(contentBId)
    expect(String(((await readAs(ownerUser, draftBId)) as any).id)).toBe(draftBId)
  })
})

describe('HC-03/HC-04 staff admin routes (preview minting, workflow queues)', () => {
  const preview = (token: string | null, id: string, cookieName = 'renegade-passkey') =>
    previewRoute(
      new Request(`${originA}/api/admin/content/preview`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          host: new URL(originA).host,
          origin: originA,
          ...(token ? { cookie: `${cookieName}=${token}` } : {}),
        },
        body: JSON.stringify({ id }),
      }),
    )

  it('staff of site A previewing site B content gets exactly the nonexistent-object response', async () => {
    const forbidden = await preview(staffAToken, contentBId)
    const forbiddenBody = await forbidden.json()
    const missing = await preview(staffAToken, randomUUID())
    const missingBody = await missing.json()
    expect(forbidden.status).toBe(404)
    expect(missing.status).toBe(404)
    expect(forbiddenBody).toEqual(missingBody)
    expect(forbiddenBody).toEqual({ error: 'Content preview is unavailable.' })
    // No preview token was minted for the site-B article.
    const tokens = await payload.find({
      collection: 'preview-tokens',
      where: { createdBy: { equals: String(staffAUser.id) } },
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(tokens.docs).toHaveLength(0)
  })

  it('positive controls: staff A previews site A; the global owner previews site B', async () => {
    const own = await preview(staffAToken, contentAId)
    expect(own.status).toBe(200)
    expect((await own.json()).url).toContain('/preview/article/')
    const owner = await preview(ownerToken, contentBId)
    expect(owner.status).toBe(200)
    expect((await owner.json()).url).toContain('/preview/article/')
  })

  it('unauthenticated, member-cookie and revoked-staff callers are refused preview access', async () => {
    expect((await preview(null, contentAId)).status).toBe(403)
    expect((await preview(memberAToken, contentAId, MEMBER_SESSION_COOKIE)).status).toBe(403)
    expect((await preview(revokedStaffToken, contentAId)).status).toBe(403)
  })

  const queues = (token: string | null, siteId: string) =>
    workflowQueuesRoute(
      new Request(`${originA}/api/admin/workflow/queues?siteId=${siteId}`, {
        headers: {
          host: new URL(originA).host,
          origin: originA,
          ...(token ? { cookie: `renegade-passkey=${token}` } : {}),
        },
      }),
    )

  it('workflow queues: staff A asking for site B gets exactly the nonexistent-site response; owner passes', async () => {
    const forbidden = await queues(staffAToken, siteBId)
    const forbiddenBody = await forbidden.json()
    const missing = await queues(staffAToken, randomUUID())
    const missingBody = await missing.json()
    expect(forbidden.status).toBe(403)
    expect(forbiddenBody).toEqual({ error: 'Staff site access required.' })
    expect(missing.status).toBe(403)
    expect(missingBody).toEqual(forbiddenBody)

    expect((await queues(staffAToken, siteAId)).status).toBe(200)
    expect((await queues(ownerToken, siteBId)).status).toBe(200)
    expect((await queues(null, siteAId)).status).toBe(403)
  })
})

describe('HC-03 member principal and revoked identities', () => {
  const memberHeaders = (token: string) => {
    const headers = new Headers()
    headers.set('cookie', `${memberSessionCookie(token, false)}; renegade-member-csrf=hard01`)
    headers.set('x-member-csrf', 'hard01')
    return headers
  }

  it('member of site A writes on site A (positive control)', async () => {
    const actor = await resolveCommunityActor(payload, memberHeaders(memberAToken), siteAId)
    expect(actor.kind).toBe('member')
    const created = await createForumThread(
      payload,
      {
        siteId: siteAId,
        forumId: forumAId,
        authorMemberId: memberAId,
        title: `HARD01 home thread ${RUN}`,
        body: 'A legitimate thread on the member\u2019s own site.',
        visibility: 'public',
      },
      { siteId: siteAId, actor },
    )
    expect(created.discussion.id).toBeTruthy()
  })

  // SKIPPED — owner-deferred posture, reproduced by HARD-01 (finding HF-18):
  // a site-A-only member CAN currently write into site B's forum because
  // member posting-standing enforcement is OFF (site-standing.ts
  // enforcementEnabled: false; the preview never blocks a write). The flip
  // is owner decision #4 (standing enforcement) — lanes prepare, never
  // enact. This case is the flip detector: unskip it when the owner rules
  // the flip, and it must then pass exactly as written.
  it.skip('member of site A only: write attempt against site B is denied and creates nothing', async () => {
    const actor = await resolveCommunityActor(payload, memberHeaders(memberAToken), siteBId)
    const before = await payload.find({
      collection: 'discussions',
      where: { forum: { equals: forumBId } },
      depth: 0,
      limit: 0,
      pagination: false,
      overrideAccess: true,
    } as never)
    await expect(
      createForumThread(
        payload,
        {
          siteId: siteBId,
          forumId: forumBId,
          authorMemberId: memberAId,
          title: `HARD01 cross-site thread ${RUN}`,
          body: 'A site-A member attempting to write into site B.',
          visibility: 'public',
        },
        { siteId: siteBId, actor },
      ),
    ).rejects.toThrow()
    const after = await payload.find({
      collection: 'discussions',
      where: { forum: { equals: forumBId } },
      depth: 0,
      limit: 0,
      pagination: false,
      overrideAccess: true,
    } as never)
    expect(after.totalDocs).toBe(before.totalDocs)
  })

  it('revoked and disabled member sessions authenticate as nobody, identically to signed-out', async () => {
    const get = (token?: string) =>
      memberSessionsRoute(
        new Request(`http://localhost:3110/api/member-auth/sessions`, {
          headers: token ? memberHeaders(token) : new Headers(),
        }),
      )
    const signedOut = await get()
    const signedOutBody = await signedOut.json()
    expect(signedOut.status).toBe(401)
    for (const token of [revokedMemberToken, disabledMemberToken]) {
      const response = await get(token)
      expect(response.status).toBe(401)
      expect(await response.json()).toEqual(signedOutBody)
    }
    const actor = await resolveCommunityActor(payload, memberHeaders(revokedMemberToken), siteAId)
    expect(actor.kind).toBe('anonymous')
  })
})

describe('HC-05 module gating (forms module)', () => {
  it('registry gating removes every forms collection/task/global when the module is disabled, and restores them when enabled', () => {
    const full = registeredPayloadDomains(loadConfig())
    const formsEntry = OPTIONAL_MODULES.find((entry) => entry.id === 'forms')!
    const allEnabled = parseEnabledModules('all')

    const withoutForms = gatePayloadRegistrations(full, {
      enabled: new Set([...allEnabled].filter((id) => id !== 'forms')),
      allowUnsafeCollectionCount: true,
    })
    const gatedSlugs = new Set(withoutForms.collections.map((collection) => collection.slug))
    for (const slug of formsEntry.collections) expect(gatedSlugs.has(slug)).toBe(false)
    const gatedTasks = new Set(withoutForms.tasks.map((task) => task.slug))
    for (const slug of formsEntry.tasks ?? []) expect(gatedTasks.has(slug)).toBe(false)
    // The always-on floor survives gating.
    for (const slug of ['users', 'sites', 'content', 'members'])
      expect(gatedSlugs.has(slug)).toBe(true)

    const withForms = gatePayloadRegistrations(full, {
      enabled: allEnabled,
      allowUnsafeCollectionCount: true,
    })
    const enabledSlugs = new Set(withForms.collections.map((collection) => collection.slug))
    for (const slug of formsEntry.collections) expect(enabledSlugs.has(slug)).toBe(true)
  })

  it('harness posture: the booted config has the forms module enabled (RENEGADE_MODULES=all)', () => {
    // This is why the route-level disabled-module leg is a documented
    // skip: with the module registered, its collections exist here.
    expect(payload.collections['form-definitions']).toBeDefined()
    expect(payload.collections['form-submissions']).toBeDefined()
  })

  it.skip('route-level: with the forms module disabled, GET /api/forms/[formId] and the submissions alternate path return 404 for member and staff — NOT RUN: scripts/run-integration.mjs pins RENEGADE_MODULES=all, so no disabled-module boot exists in this harness', () => {})
})
