import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyRegistration: vi.fn(),
  verifyAuthentication: vi.fn(),
}))

vi.mock('@simplewebauthn/server', async (importActual) => {
  const actual = (await importActual()) as Record<string, unknown>
  return {
    ...actual,
    verifyRegistrationResponse: mocks.verifyRegistration,
    verifyAuthenticationResponse: mocks.verifyAuthentication,
  }
})

import {
  beginMemberPasskeyLogin,
  beginMemberPasskeyRegistration,
  completeMemberPasskeyLogin,
  completeMemberPasskeyRegistration,
  MemberPasskeyError,
} from '../../src/modules/identity/member-passkey'
import {
  consumeIdentityToken,
  consumeMemberRecoveryCode,
  enforceAuthRateLimit,
  issueMemberRecoveryCodes,
} from '../../src/modules/identity/member-identity'
import { audienceClientKey } from '../../src/modules/audience/public-rate-limit'

/**
 * In-memory stand-in for the shared `ai_rate_windows` table: implements the
 * atomic upsert semantics of consumeDbRateLimit (increment only while below
 * the limit) keyed by (scope, window). Two pool objects over one store model
 * two web processes sharing one database.
 */
const fakeRateLimitPool = (store: Map<string, number>) => ({
  query: async (_sql: string, values: unknown[]) => {
    const [scopeKey, windowStart, limit] = values as [string, string, number]
    const key = `${scopeKey}|${windowStart}`
    const current = store.get(key) ?? 0
    if (current >= limit) return { rows: [] }
    store.set(key, current + 1)
    return { rows: [{ count: current + 1 }] }
  },
})
const payloadWithPool = (store: Map<string, number>) => ({
  db: { pool: fakeRateLimitPool(store) },
})

class MemoryStore {
  records = new Map<string, Array<Record<string, unknown>>>()
  sequence = 0
  async create(args: Record<string, unknown>) {
    const collection = String(args.collection)
    const record = {
      ...(args.data as Record<string, unknown>),
      id: `id-${++this.sequence}`,
      createdAt: new Date().toISOString(),
    }
    this.records.set(collection, [...(this.records.get(collection) ?? []), record])
    return record as { id: string }
  }
  private matches(record: Record<string, unknown>, where: Record<string, unknown>): boolean {
    if (Array.isArray(where.and)) return where.and.every((item) => this.matches(record, item))
    if (Array.isArray(where.or)) return where.or.some((item) => this.matches(record, item))
    return Object.entries(where).every(([key, condition]) => {
      if (key === 'and' || key === 'or') return true
      const value = record[key]
      if (!condition || typeof condition !== 'object') return value === condition
      const filter = condition as { equals?: unknown; exists?: boolean; in?: unknown[] }
      if ('equals' in filter) return value === filter.equals
      if ('exists' in filter) return filter.exists ? value != null : value == null
      if ('in' in filter) return filter.in?.includes(value) ?? false
      return false
    })
  }
  async find(args: {
    collection: string
    where: Record<string, unknown>
    limit?: number
    page?: number
  }) {
    const all = this.records.get(args.collection) ?? []
    const matches = all.filter((record) => this.matches(record, args.where))
    const offset = ((args.page ?? 1) - 1) * (args.limit ?? matches.length)
    return { docs: matches.slice(offset, offset + (args.limit ?? matches.length)) }
  }
  async findByID(args: { collection: string; id: string }) {
    const record = (this.records.get(args.collection) ?? []).find((value) => value.id === args.id)
    if (!record) throw new Error('not found')
    return record
  }
  async update(args: { collection: string; id: string; data: Record<string, unknown> }) {
    const records = this.records.get(args.collection) ?? []
    const record = records.find((value) => value.id === args.id)
    if (record) Object.assign(record, args.data)
    return record
  }
}

const APP_URL = 'https://example.test'
const credential = {
  id: 'cred-1',
  rawId: 'cred-1',
  type: 'public-key',
  response: {},
  clientExtensionResults: {},
} as never

async function seedMember(store: MemoryStore) {
  return store.create({
    collection: 'members',
    data: { email: 'member@example.test', status: 'active' },
  })
}

async function seedPasskey(store: MemoryStore, memberId: string, counter = 5) {
  return store.create({
    collection: 'linked-identities',
    data: {
      member: memberId,
      kind: 'passkey',
      providerKey: 'renegade-passkey',
      externalSubject: 'cred-1',
      verifiedAt: new Date().toISOString(),
      metadata: {
        publicKey: Buffer.from(new Uint8Array([1, 2, 3])).toString('base64url'),
        counter,
        deviceType: 'singleDevice',
        backedUp: false,
      },
    },
  })
}

function auditEvents(store: MemoryStore) {
  return (store.records.get('identity-audit-events') ?? []).map((row) => String(row.event))
}

describe('member passkey completion', () => {
  beforeEach(() => {
    mocks.verifyRegistration.mockReset()
    mocks.verifyAuthentication.mockReset()
  })

  it('enrolls a passkey and writes the enrolled audit row', async () => {
    const store = new MemoryStore()
    const member = await seedMember(store)
    mocks.verifyRegistration.mockResolvedValue({
      verified: true,
      registrationInfo: {
        credential: { id: 'cred-1', publicKey: new Uint8Array([1, 2, 3]), counter: 0 },
        credentialDeviceType: 'singleDevice',
        credentialBackedUp: false,
      },
    })
    const begun = await beginMemberPasskeyRegistration(store as never, {
      memberId: member.id,
      memberEmail: 'member@example.test',
      appUrl: APP_URL,
    })
    await completeMemberPasskeyRegistration(store as never, {
      memberId: member.id,
      challengeToken: begun.challengeToken,
      credential,
      appUrl: APP_URL,
    })
    expect(store.records.get('linked-identities')).toHaveLength(1)
    expect(auditEvents(store)).toContain('member.passkey.enrolled')
    // User verification must be required, not merely preferred.
    expect(mocks.verifyRegistration.mock.calls[0][0].requireUserVerification).toBe(true)
  })

  it('completes login, advances the counter, and audits completion', async () => {
    const store = new MemoryStore()
    const member = await seedMember(store)
    await seedPasskey(store, member.id, 5)
    mocks.verifyAuthentication.mockResolvedValue({
      verified: true,
      authenticationInfo: { newCounter: 6 },
    })
    const begun = await beginMemberPasskeyLogin(store as never, APP_URL)
    const result = await completeMemberPasskeyLogin(store as never, {
      challengeToken: begun.challengeToken,
      credential,
      appUrl: APP_URL,
    })
    expect(result.memberId).toBe(member.id)
    expect(result.sessionToken).toBeTruthy()
    const identity = store.records.get('linked-identities')?.[0]
    expect((identity?.metadata as { counter: number }).counter).toBe(6)
    expect(auditEvents(store)).toContain('member.passkey.login.completed')
    expect(mocks.verifyAuthentication.mock.calls[0][0].requireUserVerification).toBe(true)
  })

  it('refuses a replayed challenge', async () => {
    const store = new MemoryStore()
    const member = await seedMember(store)
    await seedPasskey(store, member.id)
    mocks.verifyAuthentication.mockResolvedValue({
      verified: true,
      authenticationInfo: { newCounter: 6 },
    })
    const begun = await beginMemberPasskeyLogin(store as never, APP_URL)
    await completeMemberPasskeyLogin(store as never, {
      challengeToken: begun.challengeToken,
      credential,
      appUrl: APP_URL,
    })
    await expect(
      completeMemberPasskeyLogin(store as never, {
        challengeToken: begun.challengeToken,
        credential,
        appUrl: APP_URL,
      }),
    ).rejects.toMatchObject({ code: 'ALREADY_USED' })
    expect(store.records.get('member-sessions')).toHaveLength(1)
  })

  it('refuses an expired challenge', async () => {
    const store = new MemoryStore()
    const member = await seedMember(store)
    await seedPasskey(store, member.id)
    const begun = await beginMemberPasskeyLogin(
      store as never,
      APP_URL,
      new Date('2026-01-01T00:00:00Z'),
    )
    await expect(
      completeMemberPasskeyLogin(
        store as never,
        { challengeToken: begun.challengeToken, credential, appUrl: APP_URL },
        new Date('2026-01-01T00:06:00Z'),
      ),
    ).rejects.toMatchObject({ code: 'EXPIRED' })
  })

  it('refuses a wrong-origin assertion and audits the failure', async () => {
    const store = new MemoryStore()
    const member = await seedMember(store)
    await seedPasskey(store, member.id)
    // SimpleWebAuthn throws on origin mismatch; the module must fail closed.
    mocks.verifyAuthentication.mockRejectedValue(new Error('Unexpected origin'))
    const begun = await beginMemberPasskeyLogin(store as never, APP_URL)
    await expect(
      completeMemberPasskeyLogin(store as never, {
        challengeToken: begun.challengeToken,
        credential,
        appUrl: APP_URL,
      }),
    ).rejects.toBeInstanceOf(MemberPasskeyError)
    expect(auditEvents(store)).toContain('member.passkey.login.failed')
    expect(store.records.get('member-sessions')).toBeUndefined()
  })

  it('refuses a revoked credential', async () => {
    const store = new MemoryStore()
    const member = await seedMember(store)
    const identity = await seedPasskey(store, member.id)
    await store.update({
      collection: 'linked-identities',
      id: identity.id,
      data: { revokedAt: new Date().toISOString() },
    })
    const begun = await beginMemberPasskeyLogin(store as never, APP_URL)
    await expect(
      completeMemberPasskeyLogin(store as never, {
        challengeToken: begun.challengeToken,
        credential,
        appUrl: APP_URL,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('refuses a regressed authenticator counter and audits it', async () => {
    const store = new MemoryStore()
    const member = await seedMember(store)
    await seedPasskey(store, member.id, 5)
    mocks.verifyAuthentication.mockResolvedValue({
      verified: true,
      authenticationInfo: { newCounter: 5 },
    })
    const begun = await beginMemberPasskeyLogin(store as never, APP_URL)
    await expect(
      completeMemberPasskeyLogin(store as never, {
        challengeToken: begun.challengeToken,
        credential,
        appUrl: APP_URL,
      }),
    ).rejects.toMatchObject({ code: 'VERIFICATION_FAILED' })
    expect(store.records.get('member-sessions')).toBeUndefined()
    const failures = (store.records.get('identity-audit-events') ?? []).filter(
      (row) => row.event === 'member.passkey.login.failed',
    )
    expect(failures).toHaveLength(1)
    expect((failures[0].details as { reason: string }).reason).toBe('counter_regressed')
  })
})

describe('consumeIdentityToken fallback path', () => {
  it('yields exactly one winner under concurrent double-consume', async () => {
    const store = new MemoryStore()
    const token = await store.create({
      collection: 'identity-tokens',
      data: { expiresAt: new Date(Date.now() + 60_000).toISOString() },
    })
    const results = await Promise.all([
      consumeIdentityToken(store as never, token.id, new Date()),
      consumeIdentityToken(store as never, token.id, new Date()),
    ])
    expect(results.filter(Boolean)).toHaveLength(1)
    expect(results).toEqual([true, false])
  })

  it('refuses an already-consumed or expired token on the fallback path', async () => {
    const store = new MemoryStore()
    const expired = await store.create({
      collection: 'identity-tokens',
      data: { expiresAt: new Date(Date.now() - 1_000).toISOString() },
    })
    await expect(consumeIdentityToken(store as never, expired.id, new Date())).resolves.toBe(false)
  })
})

describe('member recovery codes', () => {
  it('issues, consumes once, revokes other sessions, and rejects replay', async () => {
    const store = new MemoryStore()
    const member = await seedMember(store)
    const prior = await store.create({
      collection: 'member-sessions',
      data: {
        member: member.id,
        tokenHash: 'prior',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
    })
    const { recoveryCodes } = await issueMemberRecoveryCodes(store as never, member.id)
    expect(recoveryCodes).toHaveLength(10)
    const result = await consumeMemberRecoveryCode(store as never, recoveryCodes[0])
    expect(result?.memberId).toBe(member.id)
    const sessions = store.records.get('member-sessions') ?? []
    const priorAfter = sessions.find((session) => session.id === prior.id)
    expect(priorAfter?.revokedAt).toBeTruthy()
    await expect(consumeMemberRecoveryCode(store as never, recoveryCodes[0])).resolves.toBeNull()
    expect(auditEvents(store)).toContain('member.recovery_codes.issued')
    expect(auditEvents(store)).toContain('member.recovery_code.used')
    expect(auditEvents(store)).toContain('member.recovery_code.failed')
  })
})

describe('member auth throttle key', () => {
  it('does not let rotating spoofed x-forwarded-for reset the bucket', async () => {
    const previous = process.env.PROXY_MODE
    delete process.env.PROXY_MODE
    try {
      const payload = payloadWithPool(new Map())
      let last = { allowed: true, retryAfter: 0, remaining: 0 }
      for (let index = 0; index < 31; index++) {
        const headers = new Headers({ 'x-forwarded-for': `203.0.113.${index}` })
        const key = audienceClientKey(headers)
        expect(key).toBe('unknown')
        last = await enforceAuthRateLimit(payload, `passkey-login:${key}`)
      }
      expect(last.allowed).toBe(false)
    } finally {
      if (previous === undefined) delete process.env.PROXY_MODE
      else process.env.PROXY_MODE = previous
    }
  })
})
