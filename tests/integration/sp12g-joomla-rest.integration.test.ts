import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { getPayload, type Payload } from 'payload'
import sharp from 'sharp'
import { beforeAll, describe, expect, it } from 'vitest'
import config from '@payload-config'
import { POST as preflight } from '../../src/app/(frontend)/api/migration/legacy/preflight/route'
import { POST as execute } from '../../src/app/(frontend)/api/migration/legacy/execute/route'
import { POST as verify } from '../../src/app/(frontend)/api/migration/legacy/verify/[runId]/route'
import { POST as activate } from '../../src/app/(frontend)/api/migration/legacy/activate/[runId]/route'
import { POST as rollback } from '../../src/app/(frontend)/api/migration/legacy/rollback/[runId]/route'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { loadConfig } from '@/modules/core/config'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'

const source = readFileSync('tests/fixtures/joomla-rest/snapshot.json', 'utf8')
let payload: Payload
let cookie: string
let staffCookie: string
let media: Buffer
const request = (action: string, body: unknown, auth = cookie) =>
  new Request('http://localhost:3110/api/migration/legacy/' + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: auth },
    body: JSON.stringify(body),
  })
const params = (runId: string) => ({ params: Promise.resolve({ runId }) })
const body = () => ({
  pkg: {
    wxr: source,
    mediaFiles: { 'joomla-image.png': { fileName: 'joomla-image.png', buffer: media } },
  },
  options: { targetSiteMode: 'new-isolated-site', newSiteSlug: 'rest-' + randomUUID().slice(0, 8) },
})
async function readable(response: Response) {
  const data = await response.json()
  expect(response.ok, JSON.stringify(data)).toBe(true)
  return data
}
beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  payload = await getPayload({ config })
  for (const role of ['owner', 'staff'] as const) {
    const user = await payload.create({
      collection: 'users',
      data: {
        email: role + '-rest-' + randomUUID() + '@example.test',
        role,
        isGlobalOwner: role === 'owner',
      },
      overrideAccess: true,
    })
    const session = await createPasskeySession(
      { id: String(user.id), email: user.email },
      loadConfig().payloadSecret,
      async (id, expiry) => {
        await payload.db.pool.query(
          'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
          [id, user.id, expiry],
        )
      },
    )
    if (role === 'owner') cookie = 'renegade-passkey=' + session.token
    else staffCookie = 'renegade-passkey=' + session.token
  }
  media = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#112233' } })
    .png()
    .toBuffer()
}, 120_000)

describe('SP12G Joomla REST staging through real route and PostgreSQL', () => {
  it('does not write preview; denies staff and anonymous; imports public drafts once; verifies, publishes and rolls back', async () => {
    const input = body()
    const count = async () =>
      (await payload.count({ collection: 'sites', overrideAccess: true })).totalDocs
    const before = await count()
    expect((await preflight(request('preflight', input, ''))).status).toBe(403)
    expect((await execute(request('execute', input, staffCookie))).status).toBe(403)
    const plan = await readable(await preflight(request('preflight', input)))
    expect(await count()).toBe(before)
    expect(plan.sourceSummary).toMatchObject({ posts: 2, pages: 0, media: 1 })
    const applied = await readable(
      await execute(request('execute', { ...input, runId: plan.runId })),
    )
    expect(applied.stage).toBe('imported')
    expect(applied.sourceFormat).toBe('joomla-rest-snapshot')
    expect(JSON.stringify(applied)).not.toMatch(/PRIVATE|PROTECTED|private-secret/)
    expect(await count()).toBe(before + 1)
    const docs = async () =>
      (
        await payload.find({
          collection: 'content',
          where: { site: { equals: applied.siteId } },
          overrideAccess: true,
          depth: 0,
          limit: 10,
        })
      ).docs
    expect((await docs()).map((d) => d.status)).toEqual(['draft', 'draft'])
    expect(applied.createdEntityIds.mediaIds).toHaveLength(1)
    const terms = (
      await payload.find({
        collection: 'categories',
        where: { site: { equals: applied.siteId } },
        overrideAccess: true,
        depth: 0,
        limit: 10,
      })
    ).docs
    const news = terms.find((t) => t.slug === 'news')
    const local = terms.find((t) => t.slug === 'local')
    expect(String(local?.parent)).toBe(String(news?.id))
    const story = (await docs()).find((d) => d.slug === 'joomla-article')
    expect(story?.categories?.map(String)).toEqual([String(local?.id)])
    expect(story?.tags?.map(String)).toEqual(applied.createdEntityIds.tagIds.map(String))
    expect(String(story?.heroMedia)).toBe(String(applied.createdEntityIds.mediaIds[0]))

    expect(
      await readable(await execute(request('execute', { ...input, runId: plan.runId }))),
    ).toEqual(applied)
    expect(await count()).toBe(before + 1)
    const verified = await readable(await verify(request('verify', {}), params(plan.runId)))
    expect(verified.stage).toBe('verified')
    const published = await readable(await activate(request('activate', {}), params(plan.runId)))
    expect(published.stage).toBe('activated')
    expect((await docs()).map((d) => d.status)).toEqual(['published', 'published'])
    expect(
      (await readable(await rollback(request('rollback', {}), params(plan.runId)))).stage,
    ).toBe('rolled-back')
    expect(await count()).toBe(before)
  }, 120_000)
  it('refuses automatic rollback after a native user edit', async () => {
    const input = body()
    const applied = await readable(await execute(request('execute', input)))
    const id = applied.createdEntityIds.contentIds[0]
    await payload.update({
      collection: 'content',
      id,
      overrideAccess: true,
      data: { title: 'Owner edited title' },
    })
    const response = await rollback(request('rollback', {}), params(applied.runId))
    expect(response.status).toBe(400)
    expect(await response.text()).toContain('Imported records changed')
    expect(
      (await payload.findByID({ collection: 'content', id, overrideAccess: true })).title,
    ).toBe('Owner edited title')
  }, 120_000)
})
