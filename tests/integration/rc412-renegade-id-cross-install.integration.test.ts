/* eslint-disable @typescript-eslint/no-explicit-any */
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import path from 'node:path'

import { postgresAdapter } from '@payloadcms/db-postgres'
import { exportJWK, importSPKI } from 'jose'
import { Client } from 'pg'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { migrations } from '../../src/migrations'
import {
  enrollRenegadeId,
  getRenegadeIdEnrollmentStatus,
  issueAssertion,
  renegadeIdJwks,
  revokeRenegadeId,
  verifyRemoteAssertion,
  type RenegadeIdConfig,
  type RenegadeIdRemoteFetcher,
} from '../../src/modules/identity/renegade-id'

/**
 * RC4-12 #63 two-install proof, following the rc322 two-Payload/two-DB
 * pattern. Install A lives on its own database (rc412_a, created and
 * migrated here); install B is the default-config instance. B trusts A
 * via a `renegade-id-trusted-issuers` record. Transport is injected:
 * B's remote fetcher is served from A's REAL JWKS/status logic in
 * process (the RC3-01 standard) — signature verification, trust,
 * audience, scope, generation, and the live status check are all real.
 *
 * NOTE: the trusted-issuers migration (20261205_220000_rc412_*) is not
 * yet registered in src/migrations/index.ts (lead-owned), so this file
 * creates that one table directly on both databases in setup.
 */

const suffix = randomUUID().slice(0, 8)
const ORIGIN_A = `https://install-a-${suffix}.rc412.test`
const ORIGIN_B = `https://install-b-${suffix}.rc412.test`
const ORIGIN_C = `https://install-c-${suffix}.rc412.test`

const keyA1 = generateKeyPairSync('rsa', { modulusLength: 2048 })
const keyA2 = generateKeyPairSync('rsa', { modulusLength: 2048 })
const keyB = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pem = (key: any) => key.export({ type: 'pkcs8', format: 'pem' }).toString()
const pubJwk = async (key: any) =>
  exportJWK(await importSPKI(key.export({ type: 'spki', format: 'pem' }).toString(), 'RS256'))

const TRUST_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS "renegade_id_trusted_issuers" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "issuer" varchar NOT NULL,
    "audience" varchar NOT NULL,
    "allowed_scopes" jsonb NOT NULL,
    "status" varchar NOT NULL DEFAULT 'active',
    "updated_at" timestamptz NOT NULL DEFAULT now(),
    "created_at" timestamptz NOT NULL DEFAULT now()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS "renegade_id_trusted_issuers_issuer_idx" ON "renegade_id_trusted_issuers" ("issuer");
`

const baseDbUrl = process.env.DATABASE_URL ?? ''
const dbUrlFor = (name: string) => {
  const url = new URL(baseDbUrl)
  url.pathname = `/${name}`
  return url.toString()
}

let payloadA: Payload
let payloadB: Payload
let memberAId = ''
let subjectA = ''
let configA: RenegadeIdConfig
const configB: RenegadeIdConfig = {
  privateKeyPem: pem(keyB.privateKey),
  keyId: 'b-kid-1',
  appUrl: ORIGIN_B,
}
let trustId = ''
let firstAssertion = ''

const jsonResponse = (data: unknown) => ({
  ok: true,
  status: 200,
  json: async () => data,
})

/** B's view of A's HTTP surface, served by A's real module logic. */
const fetcherA: RenegadeIdRemoteFetcher = async (url) => {
  const parsed = new URL(url)
  if (parsed.pathname === '/api/renegade-id/keys')
    return jsonResponse(await renegadeIdJwks(configA))
  if (parsed.pathname === '/api/renegade-id/status')
    return jsonResponse(
      await getRenegadeIdEnrollmentStatus(payloadA as never, parsed.searchParams.get('sub') ?? ''),
    )
  return { ok: false, status: 404, json: async () => ({}) }
}

const verifyOnB = (token: string) =>
  verifyRemoteAssertion(
    payloadB as never,
    configB,
    { issuer: ORIGIN_A, audience: ORIGIN_B },
    token,
    { fetcher: fetcherA },
  )

async function issueOnA(audience: string, cfg: RenegadeIdConfig = configA) {
  const issued = await issueAssertion(payloadA as never, cfg, memberAId, { audience })
  if (!issued.ok) throw new Error(`issue on A failed: ${issued.reason}`)
  return issued.assertion
}

beforeAll(async () => {
  const admin = new Client({ connectionString: dbUrlFor('postgres') })
  await admin.connect()
  await admin.query('DROP DATABASE IF EXISTS rc412_a WITH (FORCE)')
  await admin.query('CREATE DATABASE rc412_a')
  await admin.end()

  const baseConfig = await config
  const configForA = {
    ...(baseConfig as any),
    db: postgresAdapter({
      idType: 'uuid',
      migrationDir: path.resolve(process.cwd(), 'src/migrations'),
      pool: { connectionString: dbUrlFor('rc412_a') },
      push: false,
    }),
  }
  payloadA = await getPayload({ config: configForA, key: 'rc412-install-a' })
  await (payloadA.db as any).migrate({ migrations })
  payloadB = await getPayload({ config })

  for (const dbName of ['rc412_a', new URL(baseDbUrl).pathname.slice(1)]) {
    const client = new Client({ connectionString: dbUrlFor(dbName) })
    await client.connect()
    await client.query(TRUST_TABLE_SQL)
    await client.end()
  }

  configA = { privateKeyPem: pem(keyA1.privateKey), keyId: 'a-kid-1', appUrl: ORIGIN_A }

  const member = await payloadA.create({
    collection: 'members',
    data: {
      displayName: 'Cross Install Tester',
      email: `x-${suffix}@example.test`,
      status: 'active',
    } as never,
    overrideAccess: true,
  })
  memberAId = String(member.id)
  await payloadA.create({
    collection: 'profiles',
    data: {
      member: member.id,
      displayName: 'Cross Install Tester',
      handle: `x-${suffix}`,
      visibility: 'private',
    } as never,
    overrideAccess: true,
  })
  const enrolled = await enrollRenegadeId(payloadA as never, configA, memberAId)
  if (!enrolled.ok) throw new Error('enroll on A failed')
  subjectA = enrolled.subject

  const trust = await payloadB.create({
    collection: 'renegade-id-trusted-issuers' as never,
    data: {
      issuer: ORIGIN_A,
      audience: ORIGIN_B,
      allowedScopes: ['profile.read'],
      status: 'active',
    } as never,
    overrideAccess: true,
  })
  trustId = String((trust as any).id)
}, 180_000)

afterAll(async () => {
  await (payloadA?.db as any)?.destroy?.()
})

describe('RC4-12 #63 Renegade ID cross-install (two Payloads, two DBs)', () => {
  it('A enrolls+issues (aud=B) → B verifyRemoteAssertion accepts', async () => {
    firstAssertion = await issueOnA(ORIGIN_B)
    const verified = await verifyOnB(firstAssertion)
    expect(verified).toMatchObject({
      ok: true,
      issuer: ORIGIN_A,
      subject: subjectA,
      scopes: ['profile.read'],
      generation: 1,
    })
  })

  it('refuses an assertion addressed to a third install (aud=C)', async () => {
    const token = await issueOnA(ORIGIN_C)
    const verified = await verifyOnB(token)
    expect(verified.ok).toBe(false)
    expect(verified).toMatchObject({ reason: 'audience_mismatch' })
  })

  it('refuses a scope outside the trust record', async () => {
    await payloadB.update({
      collection: 'renegade-id-trusted-issuers' as never,
      id: trustId,
      data: { allowedScopes: [] } as never,
      overrideAccess: true,
    })
    const verified = await verifyOnB(firstAssertion)
    expect(verified).toMatchObject({ ok: false, reason: 'insufficient_scope' })
    await payloadB.update({
      collection: 'renegade-id-trusted-issuers' as never,
      id: trustId,
      data: { allowedScopes: ['profile.read'] } as never,
      overrideAccess: true,
    })
  })

  it('refuses a foreign-key assertion (B key claiming A issuer)', async () => {
    const forged = await issueOnA(ORIGIN_B, {
      privateKeyPem: pem(keyB.privateKey),
      keyId: 'b-kid-1',
      appUrl: ORIGIN_A,
    })
    const verified = await verifyOnB(forged)
    expect(verified).toMatchObject({ ok: false, reason: 'invalid_assertion' })
  })

  it('follows A key rotation via refetched JWKS, then fails when the old kid is dropped', async () => {
    configA = {
      privateKeyPem: pem(keyA2.privateKey),
      keyId: 'a-kid-2',
      appUrl: ORIGIN_A,
      previousPublicKeys: [{ kid: 'a-kid-1', jwk: await pubJwk(keyA1.publicKey) }],
    }
    expect((await verifyOnB(firstAssertion)).ok).toBe(true)

    configA = { privateKeyPem: pem(keyA2.privateKey), keyId: 'a-kid-2', appUrl: ORIGIN_A }
    const afterDrop = await verifyOnB(firstAssertion)
    expect(afterDrop).toMatchObject({ ok: false, reason: 'invalid_assertion' })
  })

  it('refuses on B after A revokes (live status), and after re-enroll the old generation stays dead', async () => {
    const fresh = await issueOnA(ORIGIN_B)
    expect((await verifyOnB(fresh)).ok).toBe(true)

    await revokeRenegadeId(payloadA as never, memberAId)
    expect(await verifyOnB(fresh)).toMatchObject({ ok: false, reason: 'enrollment_revoked' })

    const reenrolled = await enrollRenegadeId(payloadA as never, configA, memberAId)
    expect(reenrolled).toMatchObject({ ok: true, generation: 2 })
    expect(await verifyOnB(fresh)).toMatchObject({ ok: false, reason: 'generation_mismatch' })
  })

  it("leaves zero linked-identities rows for A's member in B's database", async () => {
    const rows = await payloadB.find({
      collection: 'linked-identities',
      where: { externalSubject: { equals: subjectA } },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    })
    expect(rows.docs).toHaveLength(0)
  })
})
