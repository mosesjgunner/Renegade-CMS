/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from 'node:crypto'

import { getPayload, type Payload } from 'payload'
import { beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import {
  claimMemberRecoveryCode,
  consumeMemberRecoveryCode,
  digest,
  issueMemberRecoveryCodes,
} from '../../src/modules/identity/member-identity'

/**
 * V1-HARD-01 HF-05 — cross-handle proof that member recovery-code
 * consumption is a database compare-and-set, not just an in-process lock.
 *
 * Two independent Payload instances (separate `key`s, therefore separate
 * database pools) are opened against the SAME database and race to
 * consume the same recovery code. The pool path in
 * consumeMemberRecoveryCode never takes the module-level in-process
 * lock, so even though both handles live in this one test process, the
 * single-winner outcome can only come from the
 * `UPDATE member_recovery_codes ... WHERE used_at IS NULL` claim —
 * the same claim that separates two real web processes in production.
 *
 * Expected: exactly one consumer mints a session, the loser gets null,
 * exactly one member-sessions row exists for the member, and the code
 * record carries used_at. A direct claimMemberRecoveryCode race on a
 * second code asserts the claim itself is single-winner at the DB.
 *
 * DRAFTED with the HF-05 fix; not run by its author (integration legs
 * run serially under the lane coordinator).
 */

const RUN = randomUUID().slice(0, 8)
let payloadA: Payload
let payloadB: Payload
let memberId = ''

beforeAll(async () => {
  payloadA = await getPayload({ config, key: 'hard01-cas-a' })
  payloadB = await getPayload({ config, key: 'hard01-cas-b' })
  expect(payloadA).not.toBe(payloadB)
  const member = await payloadA.create({
    collection: 'members',
    data: {
      displayName: 'HARD01 CAS Member',
      email: `hard01-cas-${RUN}@example.test`,
      status: 'active',
    } as never,
    overrideAccess: true,
  })
  memberId = String(member.id)
}, 120_000)

describe('HARD-01 recovery-code compare-and-set (two payload handles, one database)', () => {
  it('mints exactly one session when two independent handles consume the same code concurrently', async () => {
    const { recoveryCodes } = await issueMemberRecoveryCodes(payloadA as never, memberId)
    const code = recoveryCodes[0]

    const results = await Promise.all([
      consumeMemberRecoveryCode(payloadA as never, code),
      consumeMemberRecoveryCode(payloadB as never, code),
    ])

    const winners = results.filter((result) => result !== null)
    expect(winners).toHaveLength(1)
    expect(winners[0]?.memberId).toBe(memberId)

    // Exactly one session row exists, minted from recovery.
    const sessions = await payloadA.find({
      collection: 'member-sessions',
      where: { member: { equals: memberId } },
      limit: 50,
      overrideAccess: true,
    } as never)
    expect(sessions.docs).toHaveLength(1)
    expect((sessions.docs[0] as unknown as Record<string, unknown>).createdFrom).toBe('recovery')

    // The code itself is burned exactly once.
    const record = (
      await payloadA.find({
        collection: 'member-recovery-codes',
        where: { codeHash: { equals: digest(code) } },
        limit: 1,
        overrideAccess: true,
      } as never)
    ).docs[0] as unknown as { usedAt?: string | null }
    expect(record.usedAt).toBeTruthy()

    // And a replay through either handle is refused.
    expect(await consumeMemberRecoveryCode(payloadB as never, code)).toBeNull()
    const after = await payloadA.find({
      collection: 'member-sessions',
      where: { member: { equals: memberId } },
      limit: 50,
      overrideAccess: true,
    } as never)
    expect(after.docs).toHaveLength(1)
  }, 120_000)

  it('lets exactly one direct claim win for the same code record', async () => {
    const { recoveryCodes } = await issueMemberRecoveryCodes(payloadA as never, memberId)
    const record = (
      await payloadA.find({
        collection: 'member-recovery-codes',
        where: { codeHash: { equals: digest(recoveryCodes[0]) } },
        limit: 1,
        overrideAccess: true,
      } as never)
    ).docs[0] as unknown as { id: string }
    const now = new Date()
    const claims = await Promise.all([
      claimMemberRecoveryCode(payloadA as never, String(record.id), now),
      claimMemberRecoveryCode(payloadB as never, String(record.id), now),
    ])
    expect(claims.filter((claimed) => claimed === true)).toHaveLength(1)
    expect(claims.filter((claimed) => claimed === false)).toHaveLength(1)
  }, 120_000)
})
