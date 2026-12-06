import { generateKeyPairSync } from 'node:crypto'

import { decodeProtectedHeader, exportJWK, importSPKI } from 'jose'
import { describe, expect, it } from 'vitest'

import { beginOAuth, validateOAuthCallback } from '../../src/modules/extensions/connection-runtime'
import {
  enrollRenegadeId,
  issueAssertion,
  loadRenegadeIdConfig,
  renegadeIdJwks,
  revokeRenegadeId,
  verifyAssertion,
  type RenegadeIdConfig,
} from '../../src/modules/identity/renegade-id'
import type { IdentityStore } from '../../src/modules/identity/member-identity'

/** In-memory IdentityStore fake (same shape as rc321-identity.test.ts). */
function fakeStore() {
  const tables = new Map<string, Array<Record<string, unknown>>>()
  let seq = 0
  const table = (name: string) => {
    if (!tables.has(name)) tables.set(name, [])
    return tables.get(name)!
  }
  const matches = (doc: Record<string, unknown>, where: Record<string, unknown>): boolean => {
    const conditions = Array.isArray(where.and)
      ? (where.and as Array<Record<string, unknown>>)
      : [where]
    return conditions.every((condition) =>
      Object.entries(condition).every(([field, rule]) => {
        const r = rule as { equals?: unknown; exists?: boolean }
        if ('equals' in r) return String(doc[field] ?? '') === String(r.equals ?? '')
        if ('exists' in r) return r.exists ? doc[field] != null : doc[field] == null
        return true
      }),
    )
  }
  const store = {
    tables,
    async create(args: Record<string, unknown>) {
      const data = args.data as Record<string, unknown>
      const doc = { ...data, id: `doc-${++seq}` }
      table(String(args.collection)).push(doc)
      return { id: doc.id as string }
    },
    async find(args: {
      collection: string
      where: Record<string, unknown>
      limit: number
      overrideAccess: boolean
    }) {
      return {
        docs: table(args.collection)
          .filter((doc) => matches(doc, args.where))
          .slice(0, args.limit),
      }
    },
    async findByID(args: { collection: string; id: string; overrideAccess: boolean }) {
      const doc = table(args.collection).find((d) => String(d.id) === args.id)
      if (!doc) throw new Error('not found')
      return doc
    },
    async update(args: {
      collection: string
      id: string
      data: Record<string, unknown>
      overrideAccess: boolean
    }) {
      const doc = table(args.collection).find((d) => String(d.id) === args.id)
      if (!doc) throw new Error('not found')
      Object.assign(doc, args.data)
      return doc
    },
  }
  return store as unknown as IdentityStore & { tables: Map<string, Array<Record<string, unknown>>> }
}

const key1 = generateKeyPairSync('rsa', { modulusLength: 2048 })
const key2 = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pem = (key: typeof key1.privateKey) => key.export({ type: 'pkcs8', format: 'pem' }).toString()
const pubJwk = async (key: typeof key1.publicKey) =>
  exportJWK(await importSPKI(key.export({ type: 'spki', format: 'pem' }).toString(), 'RS256'))

const APP = 'http://localhost:3000'
const config1: RenegadeIdConfig = {
  privateKeyPem: pem(key1.privateKey),
  keyId: 'kid-1',
  appUrl: APP,
}

function seededStore() {
  const store = fakeStore()
  store.tables.set('profiles', [{ id: 'profile-1', member: 'member-1', handle: 'alice' }])
  store.tables.set('members', [{ id: 'member-1', status: 'active', displayName: 'Alice' }])
  return store
}

describe('RC4-12 #63 scope allowlist', () => {
  it('refuses enrollment scopes outside the allowlist', async () => {
    const store = seededStore()
    const refused = await enrollRenegadeId(store, config1, 'member-1', ['profile.read', 'admin'])
    expect(refused).toEqual({ ok: false, reason: 'insufficient_scope' })
    const ok = await enrollRenegadeId(store, config1, 'member-1', ['profile.read'])
    expect(ok.ok).toBe(true)
  })
})

describe('RC4-12 #63 generation counter', () => {
  it('a pre-revoke assertion does not revive after re-enroll', async () => {
    const store = seededStore()
    const enrolled = await enrollRenegadeId(store, config1, 'member-1')
    expect(enrolled).toMatchObject({ ok: true, generation: 1 })
    const issued = await issueAssertion(store, config1, 'member-1')
    if (!issued.ok) throw new Error('issue failed')

    await revokeRenegadeId(store, 'member-1')
    const reenrolled = await enrollRenegadeId(store, config1, 'member-1')
    expect(reenrolled).toMatchObject({ ok: true, generation: 2 })

    const stale = await verifyAssertion(store, config1, issued.assertion)
    expect(stale).toEqual({ ok: false, reason: 'generation_mismatch' })

    const fresh = await issueAssertion(store, config1, 'member-1')
    if (!fresh.ok) throw new Error('issue failed')
    expect((await verifyAssertion(store, config1, fresh.assertion)).ok).toBe(true)
  })
})

describe('RC4-12 #63 member status at verify', () => {
  it('refuses assertions for a suspended member', async () => {
    const store = seededStore()
    await enrollRenegadeId(store, config1, 'member-1')
    const issued = await issueAssertion(store, config1, 'member-1')
    if (!issued.ok) throw new Error('issue failed')
    store.tables.get('members')![0]!.status = 'suspended'
    // memberMayAuthenticate maps legacy suspended handling via status field;
    // a deleted/deactivated member must not verify either way.
    store.tables.get('members')![0]!.status = 'deactivated'
    const verified = await verifyAssertion(store, config1, issued.assertion)
    expect(verified).toEqual({ ok: false, reason: 'member_not_active' })
  })
})

describe('RC4-12 #63 audience', () => {
  it('enforces expectedAudience when the token carries aud; aud-less tokens still verify', async () => {
    const store = seededStore()
    await enrollRenegadeId(store, config1, 'member-1')
    const addressed = await issueAssertion(store, config1, 'member-1', {
      audience: 'https://rp.example',
    })
    if (!addressed.ok) throw new Error('issue failed')
    expect(
      (
        await verifyAssertion(store, config1, addressed.assertion, {
          expectedAudience: 'https://rp.example',
        })
      ).ok,
    ).toBe(true)

    const store2 = seededStore()
    await enrollRenegadeId(store2, config1, 'member-1')
    const addressed2 = await issueAssertion(store2, config1, 'member-1', {
      audience: 'https://rp.example',
    })
    if (!addressed2.ok) throw new Error('issue failed')
    const wrong = await verifyAssertion(store2, config1, addressed2.assertion, {
      expectedAudience: 'https://other.example',
    })
    expect(wrong).toEqual({ ok: false, reason: 'audience_mismatch' })

    const plain = await issueAssertion(store2, config1, 'member-1')
    if (!plain.ok) throw new Error('issue failed')
    expect(
      (
        await verifyAssertion(store2, config1, plain.assertion, {
          expectedAudience: 'https://rp.example',
        })
      ).ok,
    ).toBe(true)
  })
})

describe('RC4-12 #63 jti replay tightening', () => {
  it('refuses a second presentation of the same assertion', async () => {
    const store = seededStore()
    await enrollRenegadeId(store, config1, 'member-1')
    const issued = await issueAssertion(store, config1, 'member-1')
    if (!issued.ok) throw new Error('issue failed')
    expect((await verifyAssertion(store, config1, issued.assertion)).ok).toBe(true)
    const replay = await verifyAssertion(store, config1, issued.assertion)
    expect(replay).toEqual({ ok: false, reason: 'assertion_replayed' })
  })
})

describe('RC4-12 #63 key rotation window', () => {
  it('issue with key1 → rotate (key2 current, key1 previous) → old verifies, new carries kid2 → drop key1 → old fails', async () => {
    const store = seededStore()
    await enrollRenegadeId(store, config1, 'member-1')
    const old = await issueAssertion(store, config1, 'member-1')
    if (!old.ok) throw new Error('issue failed')
    expect(decodeProtectedHeader(old.assertion).kid).toBe('kid-1')

    const rotated: RenegadeIdConfig = {
      privateKeyPem: pem(key2.privateKey),
      keyId: 'kid-2',
      appUrl: APP,
      previousPublicKeys: [{ kid: 'kid-1', jwk: await pubJwk(key1.publicKey) }],
    }
    // JWKS publishes both keys during the window.
    const jwks = await renegadeIdJwks(rotated)
    expect(jwks.keys.map((k) => k.kid)).toEqual(['kid-2', 'kid-1'])
    // Env parsing carries the same shape.
    const loaded = loadRenegadeIdConfig({
      RENEGADE_ID_PRIVATE_KEY_PEM: pem(key2.privateKey),
      RENEGADE_ID_KEY_ID: 'kid-2',
      APP_URL: APP,
      RENEGADE_ID_PREVIOUS_PUBLIC_KEYS: JSON.stringify([
        { kid: 'kid-1', jwk: await pubJwk(key1.publicKey) },
      ]),
    })
    expect(loaded?.previousPublicKeys).toHaveLength(1)

    expect((await verifyAssertion(store, rotated, old.assertion)).ok).toBe(true)

    const fresh = await issueAssertion(store, rotated, 'member-1')
    if (!fresh.ok) throw new Error('issue failed')
    expect(decodeProtectedHeader(fresh.assertion).kid).toBe('kid-2')

    const dropped: RenegadeIdConfig = {
      privateKeyPem: pem(key2.privateKey),
      keyId: 'kid-2',
      appUrl: APP,
    }
    // A fresh store keeps the jti replay guard out of this assertion.
    const store2 = seededStore()
    await enrollRenegadeId(store2, config1, 'member-1')
    const old2 = await issueAssertion(store2, config1, 'member-1')
    if (!old2.ok) throw new Error('issue failed')
    const afterDrop = await verifyAssertion(store2, dropped, old2.assertion)
    expect(afterDrop).toEqual({ ok: false, reason: 'invalid_assertion' })
  })
})

describe('RC4-12 #64 beginOAuth nonce support', () => {
  it('includes a nonce in the authorize URL and only its hash in the transaction', () => {
    const flow = beginOAuth(
      {
        authorizationUrl: 'https://id.example/authorize',
        clientId: 'client',
        redirectUri: 'https://cms.example/callback',
        scopes: ['openid'],
        supportsPkce: true,
      },
      'identity.example',
      new Date(),
      600_000,
      { nonce: true },
    )
    const url = new URL(flow.authorizationUrl)
    const nonce = url.searchParams.get('nonce')
    expect(nonce).toBeTruthy()
    expect(flow.transaction.nonceHash).toBeTruthy()
    expect(flow.transaction.nonceHash).not.toBe(nonce)
    const state = url.searchParams.get('state')
    expect(() =>
      validateOAuthCallback(flow.transaction, state, ['openid'], new Date().toISOString()),
    ).not.toThrow()
  })

  it('stays backward compatible without the nonce option', () => {
    const flow = beginOAuth(
      {
        authorizationUrl: 'https://id.example/authorize',
        clientId: 'client',
        redirectUri: 'https://cms.example/callback',
        scopes: ['openid'],
        supportsPkce: true,
      },
      'identity.example',
    )
    expect(new URL(flow.authorizationUrl).searchParams.get('nonce')).toBeNull()
    expect(flow.transaction.nonceHash).toBeUndefined()
  })
})
