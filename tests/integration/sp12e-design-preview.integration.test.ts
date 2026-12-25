import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import config from '@payload-config'
import { POST } from '../../src/app/(frontend)/api/layouts/[id]/design-preview/route'
import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'

const suffix = randomUUID().slice(0, 8)
const origin = `https://designer-${suffix}.example.test`
const source = readFileSync('tests/fixtures/designer-handoff/figma-synthetic.json', 'utf8')
let payload: Payload
let layoutId: string
let foreignLayoutId: string
let ownerCookie: string
let editorCookie: string
let memberId: string
let siteId: string
let origins: Record<string, string>

async function cookie(email: string, role: 'owner' | 'staff', member?: string) {
  const user = await payload.create({
    collection: 'users',
    data: { email, role, ...(member ? { member } : { isGlobalOwner: true }) },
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

async function request(
  id: string,
  body = source,
  auth = ownerCookie,
  from = origin,
  revision = '1',
) {
  return POST(
    new Request(`${origin}/api/layouts/${id}/design-preview?frameId=1:0&revision=${revision}`, {
      method: 'POST',
      headers: {
        host: new URL(origin).host,
        origin: from,
        cookie: auth,
        'content-type': 'application/json',
      },
      body,
    }),
    { params: Promise.resolve({ id }) },
  )
}

beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  payload = await getPayload({ config })
  const createSite = (label: string) =>
    payload.create({
      collection: 'sites',
      data: { name: label, slug: `${label}-${suffix}`, lifecycle: 'active' },
      overrideAccess: true,
    } as never)
  siteId = String((await createSite('designer-a')).id)
  const foreignSite = String((await createSite('designer-b')).id)
  const settings = await payload.findGlobal({ slug: 'site-settings', overrideAccess: true })
  origins = (settings.canonicalOriginsBySite ?? {}) as Record<string, string>
  await payload.updateGlobal({
    slug: 'site-settings',
    data: { canonicalOriginsBySite: { ...origins, [siteId]: origin } },
    overrideAccess: true,
  })
  const createLayout = (site: string) =>
    payload.create({
      collection: 'page-layouts',
      data: {
        site,
        path: `/designer-${suffix}`,
        themeId: 'neutral-starter',
        surface: 'page',
        slot: 'main',
        status: 'draft',
        layoutVersion: 1,
        blocks: [],
        unknownBlocks: [],
        revision: 1,
        revisionHistory: [],
      },
      overrideAccess: true,
    } as never)
  layoutId = String((await createLayout(siteId)).id)
  foreignLayoutId = String((await createLayout(foreignSite)).id)
  ownerCookie = await cookie(`designer-owner-${suffix}@example.test`, 'owner')
  const member = await payload.create({
    collection: 'members',
    data: {
      displayName: 'Designer editor',
      email: `designer-editor-${suffix}@example.test`,
      status: 'active',
    },
    overrideAccess: true,
  } as never)
  memberId = String(member.id)
  await payload.create({
    collection: 'member-site-roles',
    data: { member: memberId, site: siteId, role: 'contributor' },
    overrideAccess: true,
  } as never)
  editorCookie = await cookie(`designer-editor-${suffix}@example.test`, 'staff', memberId)
}, 120_000)

afterAll(async () => {
  if (payload && origins)
    await payload.updateGlobal({
      slug: 'site-settings',
      data: { canonicalOriginsBySite: origins },
      overrideAccess: true,
    })
})

describe('SP-12E actual local designer preview route', () => {
  it('returns a deterministic scoped native preview without touching the stored draft', async () => {
    const before = await payload.findByID({
      collection: 'page-layouts',
      id: layoutId,
      overrideAccess: true,
    })
    const response = await request(layoutId)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    const result = await response.json()
    expect(result).toMatchObject({
      layoutId,
      baseRevision: 1,
      preview: {
        layout: {
          siteId,
          blocks: [{ component: 'publisher.stack' }, { component: 'publisher.flex' }],
        },
      },
    })
    expect(await (await request(layoutId)).json()).toEqual(result)
    expect(
      await payload.findByID({ collection: 'page-layouts', id: layoutId, overrideAccess: true }),
    ).toEqual(before)
  })

  it('rejects anonymous, foreign origin, wrong-site staff, missing content-edit and stale revision', async () => {
    expect((await request(layoutId, source, '')).status).toBe(403)
    expect((await request(layoutId, source, ownerCookie, 'https://attacker.test')).status).toBe(403)
    expect((await request(foreignLayoutId, source, editorCookie)).status).toBe(403)
    expect((await request(layoutId, source, editorCookie)).status).toBe(403)
    expect((await request(layoutId, source, ownerCookie, origin, '2')).status).toBe(409)
    await payload.create({
      collection: 'team-memberships',
      data: {
        scopeKind: 'site',
        site: siteId,
        member: memberId,
        role: 'editor',
        status: 'active',
        grants: [],
      },
      overrideAccess: true,
    } as never)
    expect((await request(layoutId, source, editorCookie)).status).toBe(200)
    expect((await request(foreignLayoutId, source, editorCookie)).status).toBe(403)
  })

  it('rejects malformed or oversized uploads using bounded body streaming', async () => {
    expect((await request(layoutId, '{')).status).toBe(422)
    expect((await request(layoutId, ' '.repeat(1_048_577))).status).toBe(413)
  })
})
