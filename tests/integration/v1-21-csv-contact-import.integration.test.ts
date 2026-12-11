import { randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { GET, POST } from '../../src/app/(frontend)/api/admin/audience/crm/route'
import { audienceDigest } from '../../src/modules/audience/contracts'
import { classifyCsvAddresses, readAudienceCsv } from '../../src/modules/audience/csv-preview'
import { createPasskeySession } from '../../src/modules/operations/passkey-auth'
import type { SiteSetting } from '../../src/payload-types'
import config from '../../src/payload.config'

const nonce = randomUUID()
const origin = `https://crm-${nonce}.example.test`
const email = `fresh-${nonce}@example.test`
const held = `held-${nonce}@example.test`
const prior = `prior-${nonce}@example.test`
let payload: Payload
let previousSettings: SiteSetting
let site = ''
let otherSite = ''
let userId = ''
let memberId = ''
let cookie = ''

beforeAll(async () => {
  payload = await getPayload({ config })
  previousSettings = await payload.findGlobal({
    slug: 'site-settings',
    depth: 0,
    overrideAccess: true,
  })
  const createSite = async (name: string) =>
    (
      await payload.create({
        collection: 'sites',
        data: {
          name,
          slug: `${name.toLowerCase()}-${nonce}`,
          lifecycle: 'active',
          communityRegistrationPolicy: 'disabled',
          commentReactionCodes: [],
        },
        overrideAccess: true,
      })
    ).id
  site = await createSite('Import')
  otherSite = await createSite('Other')
  await payload.updateGlobal({
    slug: 'site-settings',
    data: {
      canonicalOriginsBySite: {
        ...(previousSettings.canonicalOriginsBySite as object),
        [site]: origin,
      },
    },
    overrideAccess: true,
  })
  const operatorEmail = `staff-${nonce}@example.test`
  const member = await payload.create({
    collection: 'members',
    data: { email: operatorEmail, displayName: 'Import operator', status: 'active' },
    overrideAccess: true,
  })
  memberId = member.id
  await payload.create({
    collection: 'member-site-roles',
    data: { member: member.id, site, role: 'community-manager' },
    overrideAccess: true,
  })
  const user = await payload.create({
    collection: 'users',
    data: { email: operatorEmail, role: 'administrator', member: member.id },
    overrideAccess: true,
  })
  userId = user.id
  const db = payload.db as Payload['db'] & {
    pool: { query(sql: string, params: unknown[]): Promise<unknown> }
  }
  const session = await createPasskeySession(
    user,
    process.env.PAYLOAD_SECRET!,
    async (id, expiresAt) => {
      await db.pool.query('INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)', [
        id,
        user.id,
        expiresAt,
      ])
    },
  )
  cookie = `renegade-passkey=${session.token}; renegade-active-site=${site}`
  await payload.create({
    collection: 'contacts',
    data: {
      site,
      email: prior,
      emailHash: audienceDigest(prior),
      displayName: 'Kept name',
      status: 'archived',
      retentionMode: 'permanent',
      retentionHold: 'none',
    },
    overrideAccess: true,
  })
  await payload.create({
    collection: 'suppressions',
    data: {
      site,
      emailHash: audienceDigest(held),
      occurredAt: new Date().toISOString(),
      reason: 'legal',
    },
    overrideAccess: true,
  })
  await payload.create({
    collection: 'contacts',
    data: {
      site: otherSite,
      email,
      emailHash: audienceDigest(email),
      displayName: 'Other site name',
      status: 'lead',
      retentionMode: 'permanent',
      retentionHold: 'none',
    },
    overrideAccess: true,
  })
})

afterAll(async () => {
  if (!payload || !site) return
  await payload.updateGlobal({
    slug: 'site-settings',
    data: { canonicalOriginsBySite: previousSettings.canonicalOriginsBySite ?? {} },
    overrideAccess: true,
  })
  const scoped = { site: { in: [site, otherSite].filter(Boolean) } }
  for (const collection of ['contacts', 'suppressions', 'member-site-roles'] as const)
    await payload.delete({ collection, where: scoped, overrideAccess: true })
  if (userId) await payload.delete({ collection: 'users', id: userId, overrideAccess: true })
  if (memberId) await payload.delete({ collection: 'members', id: memberId, overrideAccess: true })
  await payload.delete({
    collection: 'sites',
    where: { id: { in: [site, otherSite].filter(Boolean) } },
    overrideAccess: true,
  })
})

function request(
  body: unknown,
  options: { siteId?: string; siteOrigin?: string; anonymous?: boolean } = {},
) {
  const url = new URL('/api/admin/audience/crm', origin)
  url.search = new URLSearchParams({
    action: 'import-contacts',
    siteId: options.siteId ?? site,
  }).toString()
  return new Request(url, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: {
      host: url.host,
      origin: options.siteOrigin ?? origin,
      'content-type': 'application/json',
      ...(options.anonymous ? {} : { cookie }),
    },
  })
}

it('saves CRM leads from a messy CSV exactly once across concurrent retries, without touching consent', async () => {
  const csv = `\uFEFFFull Name,Mailbox\r\n"One, A"," ${email.toUpperCase()} "\r\nTwo,${email}\r\nBad,not-an-email\r\nExisting,${prior}\r\nHeld,${held}\r\n`
  const addresses = classifyCsvAddresses(readAudienceCsv(csv), 'Mailbox')
  expect(addresses.map(({ status }) => status)).toEqual([
    'valid',
    'duplicate',
    'invalid',
    'valid',
    'valid',
  ])
  const selected = addresses.filter(({ status }) => status === 'valid').map(({ email }) => email)
  const bytesBefore = await payload.count({ collection: 'email-deliveries', overrideAccess: true })
  const responses = await Promise.all([POST(request(selected)), POST(request(selected))])
  const receipts = await Promise.all(
    responses.map(async (r) => {
      expect(r.status).toBe(200)
      return r.json()
    }),
  )
  expect(receipts.sort((a, b) => a.created - b.created)).toEqual([
    { created: 0, existing: 2, suppressed: 1, duplicates: 0 },
    { created: 1, existing: 1, suppressed: 1, duplicates: 0 },
  ])
  const url = new URL('/api/admin/audience/crm', origin)
  url.search = new URLSearchParams({ siteId: site }).toString()
  const result = await GET(new Request(url, { headers: { cookie } }))
  expect(result.status).toBe(200)
  const { contacts } = await result.json()
  expect(contacts).toHaveLength(2)
  expect(contacts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ email, status: 'lead' }),
      expect.objectContaining({ email: prior, displayName: 'Kept name', status: 'archived' }),
    ]),
  )
  for (const collection of ['subscribers', 'consent-events'] as const) {
    const found = await payload.count({
      collection,
      where: { site: { equals: site } },
      overrideAccess: true,
    })
    expect(found.totalDocs).toBe(0)
  }
  const deliveries = await payload.count({ collection: 'email-deliveries', overrideAccess: true })
  expect(deliveries.totalDocs).toBe(bytesBefore.totalDocs)
})

it('requires an authenticated operator on the target site and an accepted origin', async () => {
  for (const options of [
    { anonymous: true },
    { siteId: otherSite },
    { siteId: '' },
    { siteOrigin: 'https://other.example.test' },
  ]) {
    const response = await POST(request(['does-not-save@example.test'], options))
    expect(response.status).toBe(403)
  }
})

it('rejects invalid and oversized inputs without writing valid rows from the same batch', async () => {
  for (const list of [
    ['does-not-save@example.test', 'invalid'],
    Array(101).fill(email),
    ['a'.repeat(161 * 1024)],
  ]) {
    const response = await POST(request(list))
    expect(response.status).toBe(400)
  }
  const { totalDocs } = await payload.count({
    collection: 'contacts',
    where: { email: { equals: 'does-not-save@example.test' } },
    overrideAccess: true,
  })
  expect(totalDocs).toBe(0)
})
