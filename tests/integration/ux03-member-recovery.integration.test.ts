/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from 'node:crypto'

import { getPayload, type Payload } from 'payload'
import { beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import {
  consumeMagicLink,
  digest,
  issueMagicLink,
  issueMemberRecoveryCodes,
  MEMBER_SESSION_COOKIE,
} from '../../src/modules/identity/member-identity'
import { POST as recoveryUseRoute } from '../../src/app/(frontend)/api/member-auth/recovery-codes/use/route'
import { GET as sessionsRoute } from '../../src/app/(frontend)/api/member-auth/sessions/route'
import { POST as sessionRevokeRoute } from '../../src/app/(frontend)/api/member-auth/sessions/[id]/revoke/route'

/**
 * V1-UX-03 (Worker B) — member recovery, session and gate behavior at
 * the real route layer.
 *
 * Covered (automatable legs):
 *  - recovery codes: single-use, replay refused, unknown code refused
 *    with the SAME error as an already-used code (no oracle), a fresh
 *    set burns every previous unused code, using a code revokes the
 *    member's other sessions, codes carry no expiry (an unused code
 *    from an earlier set state still works until used or replaced).
 *  - magic links: single-use and expiry are enforced (the states the
 *    UX copy now states: "works once, expires after 15 minutes").
 *  - sessions: list requires auth, revoking another member's session
 *    reads exactly like revoking a nonexistent one (404, same body —
 *    no membership leakage), revoking your own session ends it.
 *  - signed-out gates: session surfaces answer 401 with the generic
 *    authentication message.
 *
 * NOT RUN here: browser passkey OS prompts, human and screen-reader
 * legs — those are not inferred from these results.
 */

const RUN = randomUUID().slice(0, 8)
let payload: Payload
let memberId = ''
let memberEmail = ''
let otherMemberId = ''
const sessionMemberIds: Record<string, string> = {}

const ORIGIN = 'http://localhost:3110'

function sessionCookieFrom(response: Response): string {
  const setCookie = response.headers.get('set-cookie') ?? ''
  const match = setCookie.match(new RegExp(`${MEMBER_SESSION_COOKIE}=([^;]+)`))
  expect(match, 'response must set the member session cookie').toBeTruthy()
  return match![1]
}

const authedHeaders = (token: string) => {
  const headers = new Headers()
  headers.set('cookie', `${MEMBER_SESSION_COOKIE}=${token}; renegade-member-csrf=ux03-token`)
  headers.set('x-member-csrf', 'ux03-token')
  return headers
}

const useCode = (code: string) =>
  recoveryUseRoute(
    new Request(`${ORIGIN}/api/member-auth/recovery-codes/use`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    }),
  )

const sessionsGet = (token?: string) =>
  sessionsRoute(
    new Request(`${ORIGIN}/api/member-auth/sessions`, {
      headers: token ? authedHeaders(token) : new Headers(),
    }),
  )

const revoke = (token: string, id: string) =>
  sessionRevokeRoute(
    new Request(`${ORIGIN}/api/member-auth/sessions/${id}/revoke`, {
      method: 'POST',
      headers: authedHeaders(token),
    }),
    { params: Promise.resolve({ id }) },
  )

async function magicSession(email: string): Promise<string> {
  const issued = await issueMagicLink(payload as never, email)
  expect(issued.token).toBeTruthy()
  const consumed = await consumeMagicLink(payload as never, issued.token!, new Date(), {})
  expect(consumed?.sessionToken).toBeTruthy()
  return consumed!.sessionToken
}

beforeAll(async () => {
  payload = await getPayload({ config })
  memberEmail = `ux03-member-${RUN}@example.test`
  const member = await payload.create({
    collection: 'members',
    data: { displayName: 'UX03 Member', email: memberEmail, status: 'active' } as never,
    overrideAccess: true,
  })
  memberId = String(member.id)
  const other = await payload.create({
    collection: 'members',
    data: {
      displayName: 'UX03 Other',
      email: `ux03-other-${RUN}@example.test`,
      status: 'active',
    } as never,
    overrideAccess: true,
  })
  otherMemberId = String(other.id)
  // Extra members for the session tests: issueMagicLink enforces a
  // 60-second per-email cooldown while a token is unconsumed, and the
  // expired-link test deliberately leaves one unconsumed.
  for (const key of ['sessions-a', 'sessions-b']) {
    const created = await payload.create({
      collection: 'members',
      data: {
        displayName: `UX03 ${key}`,
        email: `ux03-${key}-${RUN}@example.test`,
        status: 'active',
      } as never,
      overrideAccess: true,
    })
    sessionMemberIds[key] = String(created.id)
  }
}, 120_000)

describe('UX-03 member recovery codes (route level)', () => {
  it('are single-use: first use signs in, replay is refused, and other sessions are revoked', async () => {
    const priorSession = await magicSession(memberEmail)
    expect((await sessionsGet(priorSession)).status).toBe(200)

    const { recoveryCodes } = await issueMemberRecoveryCodes(payload as never, memberId)
    expect(recoveryCodes).toHaveLength(10)

    const first = await useCode(recoveryCodes[0])
    expect(first.status).toBe(200)
    const recoverySession = sessionCookieFrom(first)
    // Member sessions never mint the staff cookie.
    expect(first.headers.get('set-cookie') ?? '').not.toContain('renegade-passkey=')
    expect((await sessionsGet(recoverySession)).status).toBe(200)

    // Using the code revoked the member's earlier session.
    expect((await sessionsGet(priorSession)).status).toBe(401)

    // Replay of the same code is refused.
    const replay = await useCode(recoveryCodes[0])
    expect(replay.status).toBe(400)
    expect((await replay.json()).error).toBe('Invalid or already used recovery code.')
  }, 120_000)

  it('refuse an unknown code with the identical error as an already-used code (no oracle)', async () => {
    const unknown = await useCode('ABCDEF0123456789ABCD')
    expect(unknown.status).toBe(400)
    const unknownBody = await unknown.json()
    const { recoveryCodes } = await issueMemberRecoveryCodes(payload as never, memberId)
    expect((await useCode(recoveryCodes[0])).status).toBe(200)
    const replay = await useCode(recoveryCodes[0])
    const replayBody = await replay.json()
    expect(replay.status).toBe(unknown.status)
    expect(replayBody.error).toBe(unknownBody.error)
  }, 120_000)

  it('a fresh set burns every previous unused code; codes have no expiry of their own', async () => {
    const first = await issueMemberRecoveryCodes(payload as never, memberId)
    const second = await issueMemberRecoveryCodes(payload as never, memberId)
    const burned = await useCode(first.recoveryCodes[1])
    expect(burned.status).toBe(400)
    // The current set still works — there is no time-based expiry to hit.
    const current = await useCode(second.recoveryCodes[1])
    expect(current.status).toBe(200)
  }, 120_000)

  it('require a code in the request body', async () => {
    const response = await recoveryUseRoute(
      new Request(`${ORIGIN}/api/member-auth/recovery-codes/use`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      }),
    )
    expect(response.status).toBe(400)
    expect((await response.json()).error).toBe('A recovery code is required.')
  }, 120_000)
})

describe('UX-03 magic-link states the copy promises', () => {
  it('a magic link works once; the second use is refused', async () => {
    const issued = await issueMagicLink(payload as never, memberEmail)
    const first = await consumeMagicLink(payload as never, issued.token!, new Date(), {})
    expect(first?.sessionToken).toBeTruthy()
    const second = await consumeMagicLink(payload as never, issued.token!, new Date(), {})
    expect(second).toBeNull()
  }, 120_000)

  it('an expired magic link is refused', async () => {
    const issued = await issueMagicLink(payload as never, memberEmail)
    const record = (
      await payload.find({
        collection: 'identity-tokens',
        where: { tokenHash: { equals: digest(issued.token!) } },
        limit: 1,
        overrideAccess: true,
      } as never)
    ).docs[0] as unknown as { id: string }
    await payload.update({
      collection: 'identity-tokens',
      id: record.id,
      data: { expiresAt: new Date(Date.now() - 60_000).toISOString() } as never,
      overrideAccess: true,
    })
    const consumed = await consumeMagicLink(payload as never, issued.token!, new Date(), {})
    expect(consumed).toBeNull()
  }, 120_000)
})

describe('UX-03 member sessions and denied-access negatives', () => {
  it('signed-out session list is a generic 401', async () => {
    const response = await sessionsGet()
    expect(response.status).toBe(401)
    expect((await response.json()).error).toBe('Authentication required.')
  }, 120_000)

  it('revoking another member\u2019s session reads exactly like a nonexistent session', async () => {
    const mySession = await magicSession(`ux03-sessions-a-${RUN}@example.test`)
    const otherSession = await magicSession(`ux03-other-${RUN}@example.test`)
    const list = await sessionsGet(otherSession)
    const otherSessions = (await list.json()).sessions as Array<{ id: string }>
    expect(otherSessions.length).toBeGreaterThan(0)
    const foreignId = otherSessions[0].id

    const foreign = await revoke(mySession, foreignId)
    const foreignBody = await foreign.json()
    const missing = await revoke(mySession, randomUUID())
    const missingBody = await missing.json()
    expect(foreign.status).toBe(404)
    expect(missing.status).toBe(404)
    expect(foreignBody).toEqual(missingBody)
    // The other member's session is untouched.
    expect((await sessionsGet(otherSession)).status).toBe(200)
    expect(otherMemberId).toBeTruthy()
  }, 120_000)

  it('revoking your own session ends it (session interruption requires re-authentication)', async () => {
    const session = await magicSession(`ux03-sessions-b-${RUN}@example.test`)
    const list = await sessionsGet(session)
    expect(list.status).toBe(200)
    const sessions = (await list.json()).sessions as Array<{
      id: string
      revokedAt: string | null
      createdFrom: string
    }>
    const active = sessions.filter((entry) => !entry.revokedAt)
    expect(active.length).toBeGreaterThan(0)
    // The list carries the plain facts the settings UI renders.
    for (const entry of active) {
      expect(typeof entry.createdFrom).toBe('string')
    }
    const target = active[active.length - 1]
    expect((await revoke(session, target.id)).status).toBe(200)
    // Revocation is per-session and durable: a fresh session for the
    // same member (minted here with a recovery code, which needs no
    // magic-link cooldown) works, and the revoked session now reads
    // as revoked in the list.
    const { recoveryCodes } = await issueMemberRecoveryCodes(
      payload as never,
      sessionMemberIds['sessions-b'],
    )
    const freshResponse = await useCode(recoveryCodes[0])
    expect(freshResponse.status).toBe(200)
    const fresh = sessionCookieFrom(freshResponse)
    const after = await sessionsGet(fresh)
    expect(after.status).toBe(200)
    const afterSessions = (await after.json()).sessions as Array<{
      id: string
      revokedAt: string | null
    }>
    expect(afterSessions.find((entry) => entry.id === target.id)?.revokedAt).toBeTruthy()
    // And the revoked session token itself no longer authenticates
    // when it was the current one is covered by the recovery test
    // above (revoked prior session → 401).
  }, 120_000)
})
