import { randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { POST } from '../../src/app/(frontend)/api/admin/audience/campaign/route'
import type { MessageDesign } from '../../src/modules/audience/email-composer'
import { createPasskeySession } from '../../src/modules/operations/passkey-auth'
import type { SiteSetting } from '../../src/payload-types'
import config from '../../src/payload.config'

const nonce = randomUUID()
const origin = `https://campaign-${nonce}.example.test`
let payload: Payload
let priorOrigins: SiteSetting['canonicalOriginsBySite']
let siteId = ''
let userId = ''
let memberId = ''
let cookie = ''

beforeAll(async () => {
  payload = await getPayload({ config })
  const settings = await payload.findGlobal({
    slug: 'site-settings',
    depth: 0,
    overrideAccess: true,
  })
  priorOrigins = settings.canonicalOriginsBySite
  const site = await payload.create({
    collection: 'sites',
    data: {
      name: 'Preview fixture',
      slug: `campaign-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'disabled',
      commentReactionCodes: [],
    },
    overrideAccess: true,
  })
  siteId = site.id
  await payload.updateGlobal({
    slug: 'site-settings',
    data: { canonicalOriginsBySite: { ...(priorOrigins as object), [siteId]: origin } },
    overrideAccess: true,
  })
  const email = `operator-${nonce}@example.test`
  const member = await payload.create({
    collection: 'members',
    data: { email, displayName: 'Campaign operator', status: 'active' },
    overrideAccess: true,
  })
  memberId = member.id
  await payload.create({
    collection: 'member-site-roles',
    data: { member: memberId, site: siteId, role: 'community-manager' },
    overrideAccess: true,
  })
  const user = await payload.create({
    collection: 'users',
    data: { email, role: 'administrator', member: memberId },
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
        userId,
        expiresAt,
      ])
    },
  )
  cookie = `renegade-passkey=${session.token}; renegade-active-site=${siteId}`
})

afterAll(async () => {
  if (!payload || !siteId) return
  await payload.updateGlobal({
    slug: 'site-settings',
    data: { canonicalOriginsBySite: priorOrigins ?? {} },
    overrideAccess: true,
  })
  await payload.delete({
    collection: 'member-site-roles',
    where: { site: { equals: siteId } },
    overrideAccess: true,
  })
  if (userId) await payload.delete({ collection: 'users', id: userId, overrideAccess: true })
  if (memberId) await payload.delete({ collection: 'members', id: memberId, overrideAccess: true })
  await payload.delete({
    collection: 'publications',
    where: { site: { equals: siteId } },
    overrideAccess: true,
  })
  await payload.delete({ collection: 'sites', id: siteId, overrideAccess: true })
})

it('uses the selected site’s footer links in preview, without saving or dispatching', async () => {
  const messageDesign: MessageDesign = {
    version: 1,
    templateVersion: 'fixture',
    locale: 'en',
    tokens: {},
    plainTextStrategy: 'generated',
    personalization: { missingValue: 'fallback', fallbacks: {} },
    blocks: [
      { type: 'heading', text: 'News from {{site.name}}' },
      {
        type: 'content-card',
        source: {
          contentId: 'episode-fixture',
          revisionId: 'episode-revision-fixture',
          title: 'An episode',
          url: `${origin}/podcast/episode`,
        },
      },
      {
        type: 'legal',
        address: 'Fixture address',
        preferenceUrl: '/subscribe/preferences',
        unsubscribeUrl: '/unsubscribe',
      },
    ],
  }
  const url = new URL('/api/admin/audience/campaign', origin)
  const response = await POST(
    new Request(url, {
      method: 'POST',
      headers: { cookie, host: url.host, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'preview', messageDesign }),
    }),
  )
  expect(response.status).toBe(200)
  const result = await response.json()
  expect(result.html).toContain('News from Preview fixture')
  expect(result.html).toContain(`href="${origin}/subscribe/preferences"`)
  expect(result.html).toContain(`href="${origin}/unsubscribe"`)
  expect(result.text).toContain('News from Preview fixture')
  expect(result.text).toContain('An episode')
  const messages = await payload.count({
    collection: 'email-messages',
    where: { site: { equals: siteId } },
    overrideAccess: true,
  })
  expect(messages.totalDocs).toBe(0)
})
