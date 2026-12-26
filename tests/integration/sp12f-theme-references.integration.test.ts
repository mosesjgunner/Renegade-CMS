import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { getPayload, type Payload } from 'payload'
import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import config from '@payload-config'
import { POST } from '../../src/app/(frontend)/api/admin/themes/route'
import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'

const suffix = randomUUID().slice(0, 8)
const origin = `https://theme-reference-${suffix}.example.test`
const source = readFileSync(
  'tests/fixtures/theme-references/wordpress-directory-synthetic.json',
  'utf8',
)
let payload: Payload
let siteId: string
let foreignSite: string
let grantId: string
let cookie: string
let staffCookie: string
let origins: Record<string, string>
async function authCookie(role: 'owner' | 'staff', member: string) {
  const email = `reference-${role}-${suffix}@example.test`
  const user = await payload.create({
    collection: 'users',
    data: { email, role, member, isGlobalOwner: false },
    overrideAccess: true,
    context: { skipEnrollmentToken: true, seeding: true },
  } as never)
  const session = await createPasskeySession(
    { id: String(user.id), email },
    loadConfig().payloadSecret,
    async (id, expiresAt) => {
      await payload.db.pool.query(
        'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
        [id, user.id, expiresAt],
      )
    },
  )
  return `renegade-passkey=${session.token}`
}
async function request(site = siteId, body = source, auth = cookie, from = origin, query = '') {
  const params = new URLSearchParams({ site, query, mode: 'inspect-references' })
  return POST(
    new Request(`${origin}/api/admin/themes?${params}`, {
      method: 'POST',
      headers: {
        host: new URL(origin).host,
        origin: from,
        cookie: auth,
        'content-type': 'application/json',
      },
      body,
    }),
  )
}
beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  payload = await getPayload({ config })
  const createSite = (label: string) =>
    payload.create({
      collection: 'sites',
      data: { name: label, slug: label + '-' + suffix, lifecycle: 'active' },
      overrideAccess: true,
    } as never)
  siteId = String((await createSite('reference-a')).id)
  foreignSite = String((await createSite('reference-b')).id)
  const settings = await payload.findGlobal({ slug: 'site-settings', overrideAccess: true })
  origins = (settings.canonicalOriginsBySite ?? {}) as Record<string, string>
  await payload.updateGlobal({
    slug: 'site-settings',
    data: { canonicalOriginsBySite: { ...origins, [siteId]: origin } },
    overrideAccess: true,
  })
  const member = await payload.create({
    collection: 'members',
    data: {
      displayName: 'Theme reference owner',
      email: `reference-member-${suffix}@example.test`,
      status: 'active',
    },
    overrideAccess: true,
  } as never)
  grantId = String(
    (
      await payload.create({
        collection: 'member-site-roles',
        data: { member: String(member.id), site: siteId, role: 'contributor' },
        overrideAccess: true,
      } as never)
    ).id,
  )
  cookie = await authCookie('owner', String(member.id))
  const staffMember = await payload.create({
    collection: 'members',
    data: {
      displayName: 'Theme reference staff',
      email: `reference-staff-member-${suffix}@example.test`,
      status: 'active',
    },
    overrideAccess: true,
  } as never)
  await payload.create({
    collection: 'member-site-roles',
    data: { member: String(staffMember.id), site: siteId, role: 'contributor' },
    overrideAccess: true,
  } as never)
  staffCookie = await authCookie('staff', String(staffMember.id))
}, 120_000)
afterAll(async () => {
  if (payload && origins)
    await payload.updateGlobal({
      slug: 'site-settings',
      data: { canonicalOriginsBySite: origins },
      overrideAccess: true,
    })
})
async function readState() {
  const [theme, layouts, media] = await Promise.all([
    payload.db.pool.query('SELECT * FROM presentation_theme_state WHERE site_id=$1', [siteId]),
    payload.find({
      collection: 'page-layouts',
      where: { site: { equals: siteId } },
      limit: 100,
      overrideAccess: true,
    }),
    payload.find({
      collection: 'media-assets',
      where: { site: { equals: siteId } },
      limit: 100,
      overrideAccess: true,
    }),
  ])
  return { theme: theme.rows, layouts: layouts.docs, media: media.docs }
}
describe('SP-12F actual scoped directory reference route', () => {
  it('normalizes local reference metadata and leaves native theme/content/media state unchanged', async () => {
    const before = await readState()
    const result = await request(siteId, source, cookie, origin, 'editorial')
    expect(result.status, await result.clone().text()).toBe(200)
    expect(result.headers.get('cache-control')).toBe('private, no-store')
    const data = await result.json()
    expect(data.references).toHaveLength(1)
    expect(data.references[0]).toMatchObject({
      rights: 'not-verified',
      entitlement: 'not-verified',
      compatibility: 'unknown',
      acquisition: 'reference-only',
    })
    expect(JSON.stringify(data)).not.toMatch(/must-not-leak|127\.0\.0\.1|untrusted\.example/)
    expect(await (await request(siteId, source, cookie, origin, 'editorial')).json()).toEqual(data)
    expect(await readState()).toEqual(before)
  })
  it('denies anonymous, staff, wrong-site, foreign origin, and malformed or oversized requests', async () => {
    expect((await request(siteId, source, '')).status).toBe(403)
    expect((await request(siteId, source, staffCookie)).status).toBe(403)
    expect((await request(foreignSite)).status).toBe(403)
    expect((await request(siteId, source, cookie, 'https://attacker.test')).status).toBe(403)
    expect((await request(siteId, '{')).status).toBe(422)
    expect((await request(siteId, ' '.repeat(1_048_577))).status).toBe(413)
    expect((await request(siteId, source, cookie, origin, 'x'.repeat(101))).status).toBe(400)
    await payload.delete({ collection: 'member-site-roles', id: grantId, overrideAccess: true })
    expect((await request()).status).toBe(403)
  })
})
