import { randomBytes, randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { EncryptedCredentialBoundary } from '@/modules/extensions/connection-runtime'
import { PostgresProviderConnectionStore } from '@/modules/extensions/provider-connection-store'
import { MapConnectionStore, readVerifiedPublicMap } from '@/modules/location/map-connection-store'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'

const siteA = randomUUID(),
  siteB = randomUUID()
const keyring = { activeKeyId: 'v1', keys: { v1: randomBytes(32).toString('base64url') } }
const cipher = new EncryptedCredentialBoundary(keyring)
const fixtureKey = 'AIza' + 'x'.repeat(35)
const origin = 'https://site-a.example.test'
let pool: Pool
const scope = (siteId: string, manage = true) => ({
  siteId,
  actorId: 'fixture-operator',
  authorize: async (id: string, access: 'read' | 'manage') => {
    if (id !== siteId || (!manage && access === 'manage')) throw new Error('Denied')
  },
})
beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 })
  for (const id of [siteA, siteB])
    await pool.query(
      "INSERT INTO sites(id,name,slug,lifecycle) VALUES($1::uuid,$1::text,$1::text,'active')",
      [id],
    )
})
afterAll(async () => {
  await pool?.end()
})
describe('SP12I location on the canonical shared connection table', () => {
  it('requires approved restrictions, stores public display key encrypted, denies stock and foreign tenant, stays unverified', async () => {
    const a = new MapConnectionStore(pool, cipher, scope(siteA))
    const b = new MapConnectionStore(pool, cipher, scope(siteB))
    const stock = new PostgresProviderConnectionStore(pool, cipher, scope(siteA))
    const input = { publicKey: fixtureKey, origin, restrictionsConfirmed: true }
    expect(await a.list()).toEqual([])
    await expect(
      new MapConnectionStore(pool, cipher, scope(siteA, false)).configure(input),
    ).rejects.toThrow(/Denied/)
    await expect(a.configure({ ...input, restrictionsConfirmed: false })).rejects.toThrow(
      /restricted/i,
    )
    const configured = await a.configure(input)
    expect(configured).toMatchObject({ status: 'unconfigured', verified: false, testedAt: null })
    expect(JSON.stringify(configured)).not.toContain(fixtureKey)
    expect(await b.list()).toEqual([])
    expect(await stock.list()).toEqual([])
    expect(await stock.findConnection(siteA, configured.id)).toBeNull()
    await expect(stock.disconnect(configured.id)).rejects.toThrow(/unavailable/)
    await expect(b.disconnect(configured.id)).rejects.toThrow(/unavailable/)
    const row = (
      await pool.query(
        'SELECT credential_envelope,credential_ref FROM extension_runtime_connections WHERE id=$1',
        [configured.id],
      )
    ).rows[0]
    expect(JSON.stringify(row)).not.toContain(fixtureKey)
    expect(cipher.decrypt(row.credential_envelope)).toMatchObject({
      credentialClass: 'restricted-public-display-key',
      publicKey: fixtureKey,
      restrictedOrigin: origin,
      siteId: siteA,
    })
    const context = {
      siteId: siteA,
      origin,
      address: '10 Example Rd',
      now: new Date().toISOString(),
    }
    expect(await readVerifiedPublicMap(pool, cipher, context)).toBeNull()
    // Explicit synthetic receipt cannot enable a public map. No real marker
    // is ever manufactured by a fixture or route.
    await expect(
      a.verify(configured.id, 'https://foreign.example.test', async () => {
        throw new Error('Must never call probe for a foreign origin')
      }),
    ).rejects.toThrow(/unavailable/i)
    await expect(
      a.verify(configured.id, origin, async (probe) => {
        await a.configure(input)
        return { ...probe, source: 'fixture', supported: true }
      }),
    ).rejects.toThrow(/Connection changed/)
    const tested = await a.verify(configured.id, origin, async (input) => ({
      ...input,
      source: 'fixture',
      supported: true,
    }))
    expect(tested).toMatchObject({ status: 'active', verified: false, testedAt: null })
    expect(await readVerifiedPublicMap(pool, cipher, context)).toBeNull()
    expect((await a.list())[0].verified).toBe(false)
    const replaced = await a.configure({ ...input, publicKey: 'AIza' + 'y'.repeat(35) })
    expect(replaced.id).toBe(configured.id)
    expect(replaced.verified).toBe(false)
    const disconnected = await a.disconnect(configured.id)
    expect(disconnected.status).toBe('disconnected')
    const cleared = (
      await pool.query(
        'SELECT credential_envelope,credential_ref,verification_source FROM extension_runtime_connections WHERE id=$1',
        [configured.id],
      )
    ).rows[0]
    expect(cleared).toEqual({
      credential_envelope: null,
      credential_ref: null,
      verification_source: null,
    })
    const audit = (
      await pool.query(
        "SELECT subject,action FROM integration_audit_events WHERE site_id=$1 AND subject->>'connectionId'=$2",
        [siteA, configured.id],
      )
    ).rows
    expect(audit.map((r) => r.action)).toEqual(
      expect.arrayContaining(['connection.configured', 'connection.disconnected']),
    )
    expect(JSON.stringify(audit)).not.toContain(fixtureKey)
  })
})
