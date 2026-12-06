/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from 'node:crypto'

import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '@/payload.config'
import { GET, PATCH, POST } from '@/app/(frontend)/api/v1/[...segments]/route'
import { issueMachineCredential, type IntegrationScope } from '@/modules/integrations/service'
import { resetApiRateLimitsForTest } from '@/modules/integrations/rate-limit'

/**
 * RC4-12 #74 — machine-API proof for the v1 routes.
 *
 * Before this pass the v1 machine routes had zero tests. These tests
 * drive the REAL route handlers with REAL issued credentials against
 * real Payload + Postgres: create/idempotency, scoped reads, draft
 * updates, cross-site invisibility, revocation, and the write rate
 * limit at its configured cap.
 */

const suffix = randomUUID().slice(0, 8)
const ORIGIN = (process.env.APP_URL ?? 'http://127.0.0.1:3114').replace(/\/$/, '')
const FULL_SCOPES: IntegrationScope[] = [
  'content.read',
  'content.draft.read',
  'content.draft.write',
]

describe('v1 machine API (RC4-12)', () => {
  let payload: Payload
  let siteA = ''
  let siteB = ''
  let publicationA = ''
  let fullToken = ''
  let fullClientId = ''
  let readOnlyToken = ''
  let createdId = ''
  let siteBDraftId = ''
  let siteBPublishedId = ''
  let publishedAId = ''

  const call = async (
    method: 'GET' | 'POST' | 'PATCH',
    segments: string[],
    token: string,
    options: { body?: unknown; key?: string; query?: string } = {},
  ) => {
    const handler = method === 'GET' ? GET : method === 'POST' ? POST : PATCH
    const response = await handler(
      new Request(`${ORIGIN}/api/v1/${segments.join('/')}${options.query ?? ''}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          ...(options.key ? { 'idempotency-key': options.key } : {}),
        },
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      }),
      { params: Promise.resolve({ segments }) },
    )
    if (!response) throw new Error('v1 route handler returned no response')
    const json: any = await response.json().catch(() => null)
    return { status: response.status, json, headers: response.headers }
  }

  const makeClient = async (input: {
    name: string
    site: string
    publication?: string
    scopes: IntegrationScope[]
  }) => {
    const issued = issueMachineCredential({
      id: randomUUID(),
      name: input.name,
      siteId: input.site,
      publicationId: input.publication ?? null,
      spaceId: null,
      scopes: input.scopes,
      expiresAt: null,
      revokedAt: null,
    })
    const doc = await payload.create({
      collection: 'api-clients' as never,
      data: {
        name: input.name,
        site: input.site,
        publication: input.publication,
        tokenPrefix: issued.credential.tokenPrefix,
        tokenHash: issued.credential.tokenHash,
        scopes: input.scopes,
      } as never,
      overrideAccess: true,
    })
    return { token: issued.token, clientId: String((doc as any).id) }
  }

  const seedContent = async (input: {
    site: string
    publication?: string
    status: string
    label: string
  }) => {
    const doc = await payload.create({
      collection: 'content' as never,
      data: {
        site: input.site,
        publication: input.publication,
        contentType: 'article',
        title: `RC412 ${input.label} ${suffix}`,
        slug: `rc412-${input.label}-${suffix}-${randomUUID().slice(0, 6)}`,
        canonicalPath: `/rc412/${input.label}-${suffix}-${randomUUID().slice(0, 6)}`,
        // Published content must carry editor body content (hierarchy hook).
        body: {
          root: {
            type: 'root',
            version: 1,
            children: [
              {
                type: 'paragraph',
                version: 1,
                children: [{ type: 'text', version: 1, text: 'RC4-12 fixture body' }],
              },
            ],
          },
        },
        status: input.status,
      } as never,
      overrideAccess: true,
    })
    return String((doc as any).id)
  }

  beforeAll(async () => {
    resetApiRateLimitsForTest()
    payload = await getPayload({ config })
    const mkSite = async (label: string) =>
      String(
        (
          (await payload.create({
            collection: 'sites' as never,
            data: {
              name: `RC4-12 API ${label} ${suffix}`,
              slug: `rc412-api-${label}-${suffix}`,
              lifecycle: 'active',
            } as never,
            overrideAccess: true,
          })) as any
        ).id,
      )
    siteA = await mkSite('alpha')
    siteB = await mkSite('beta')
    publicationA = String(
      (
        (await payload.create({
          collection: 'publications' as never,
          data: {
            site: siteA,
            name: `RC4-12 Publication ${suffix}`,
            slug: `rc412-pub-${suffix}`,
            status: 'active',
          } as never,
          overrideAccess: true,
        })) as any
      ).id,
    )
    const full = await makeClient({ name: `full-${suffix}`, site: siteA, scopes: FULL_SCOPES })
    fullToken = full.token
    fullClientId = full.clientId
    readOnlyToken = (
      await makeClient({ name: `ro-${suffix}`, site: siteA, scopes: ['content.read'] })
    ).token
    siteBDraftId = await seedContent({ site: siteB, status: 'draft', label: 'b-draft' })
    siteBPublishedId = await seedContent({ site: siteB, status: 'published', label: 'b-pub' })
    publishedAId = await seedContent({ site: siteA, status: 'published', label: 'a-pub' })
  })

  afterAll(async () => {
    for (const [collection, where] of [
      ['api-request-records', { site: { in: [siteA, siteB] } }],
      ['content', { site: { in: [siteA, siteB] } }],
      ['api-clients', { site: { in: [siteA, siteB] } }],
      ['publications', { site: { in: [siteA, siteB] } }],
      ['sites', { id: { in: [siteA, siteB] } }],
    ] as const) {
      const found = await payload
        .find({
          collection: collection as never,
          where: where as never,
          limit: 500,
          depth: 0,
          overrideAccess: true,
        })
        .catch(() => ({ docs: [] as Array<{ id: string }> }))
      for (const doc of found.docs as Array<{ id: string }>)
        await payload
          .delete({ collection: collection as never, id: doc.id, overrideAccess: true })
          .catch(() => undefined)
    }
  })

  it('POST creates a draft (201), replays idempotently, and conflicts on a changed body', async () => {
    const body = {
      title: `Machine draft ${suffix}`,
      slug: `machine-draft-${suffix}`,
      canonical_path: `/machine/${suffix}`,
      content_type: 'article',
    }
    const created = await call('POST', ['content'], fullToken, { body, key: `create-${suffix}` })
    expect(created.status).toBe(201)
    expect(created.json?.data?.status).toBe('draft')
    createdId = String(created.json?.data?.id)
    expect(createdId).toBeTruthy()

    const replay = await call('POST', ['content'], fullToken, { body, key: `create-${suffix}` })
    expect(replay.status).toBe(201)
    expect(replay.headers.get('idempotency-replayed')).toBe('true')
    expect(String(replay.json?.data?.id)).toBe(createdId)

    const conflict = await call('POST', ['content'], fullToken, {
      body: { ...body, title: 'Changed title' },
      key: `create-${suffix}`,
    })
    expect(conflict.status).toBe(409)
    expect(conflict.json?.error?.code).toBe('idempotency_conflict')
  })

  it('GET list contains the draft and GET one returns it', async () => {
    const list = await call('GET', ['content'], fullToken)
    expect(list.status).toBe(200)
    const ids = (list.json?.data ?? []).map((doc: any) => String(doc.id))
    expect(ids).toContain(createdId)
    const one = await call('GET', ['content', createdId], fullToken)
    expect(one.status).toBe(200)
    expect(one.json?.data?.title).toBe(`Machine draft ${suffix}`)
  })

  it('PATCH updates the credential-owned draft and replays idempotently', async () => {
    const body = { title: `Machine draft updated ${suffix}` }
    const updated = await call('PATCH', ['content', createdId], fullToken, {
      body,
      key: `patch-${suffix}`,
    })
    expect(updated.status).toBe(200)
    expect(updated.json?.data?.title).toBe(body.title)
    expect(updated.json?.data?.status).toBe('draft')

    const replay = await call('PATCH', ['content', createdId], fullToken, {
      body,
      key: `patch-${suffix}`,
    })
    expect(replay.status).toBe(200)
    expect(replay.headers.get('idempotency-replayed')).toBe('true')

    const conflict = await call('PATCH', ['content', createdId], fullToken, {
      body: { title: 'Other title' },
      key: `patch-${suffix}`,
    })
    expect(conflict.status).toBe(409)

    const one = await call('GET', ['content', createdId], fullToken)
    expect(one.json?.data?.title).toBe(body.title)
  })

  it('PATCH refuses published content', async () => {
    const result = await call('PATCH', ['content', publishedAId], fullToken, {
      body: { title: 'Should not stick' },
      key: `patch-published-${suffix}`,
    })
    expect(result.status).toBe(409)
    expect(result.json?.error?.code).toBe('content_not_draft')
  })

  it('read-only-scope token cannot write (POST and PATCH are 403)', async () => {
    const post = await call('POST', ['content'], readOnlyToken, {
      body: {
        title: 'Nope',
        slug: `nope-${suffix}`,
        canonical_path: `/nope-${suffix}`,
      },
      key: `ro-post-${suffix}`,
    })
    expect(post.status).toBe(403)
    const patch = await call('PATCH', ['content', createdId], readOnlyToken, {
      body: { title: 'Nope' },
      key: `ro-patch-${suffix}`,
    })
    expect(patch.status).toBe(403)
  })

  it('draft reads require the draft scope', async () => {
    const drafts = await call('GET', ['content'], readOnlyToken, { query: '?status=draft' })
    expect(drafts.status).toBe(403)
    const list = await call('GET', ['content'], readOnlyToken)
    expect(list.status).toBe(200)
    const ids = (list.json?.data ?? []).map((doc: any) => String(doc.id))
    expect(ids).not.toContain(createdId)
    expect(ids).toContain(publishedAId)
    const one = await call('GET', ['content', createdId], readOnlyToken)
    expect(one.status).toBe(404)
  })

  it('site-A token cannot see or touch site-B content', async () => {
    const list = await call('GET', ['content'], fullToken)
    const ids = (list.json?.data ?? []).map((doc: any) => String(doc.id))
    expect(ids).not.toContain(siteBDraftId)
    expect(ids).not.toContain(siteBPublishedId)
    expect((await call('GET', ['content', siteBDraftId], fullToken)).status).toBe(404)
    expect((await call('GET', ['content', siteBPublishedId], fullToken)).status).toBe(404)
    const patch = await call('PATCH', ['content', siteBDraftId], fullToken, {
      body: { title: 'Cross-site edit' },
      key: `patch-b-${suffix}`,
    })
    expect(patch.status).toBe(404)
  })

  it('revoked token is rejected with 401', async () => {
    const client = await makeClient({
      name: `revoked-${suffix}`,
      site: siteA,
      scopes: FULL_SCOPES,
    })
    await payload.update({
      collection: 'api-clients' as never,
      id: client.clientId,
      data: { revokedAt: new Date().toISOString() } as never,
      overrideAccess: true,
    })
    const result = await call('GET', ['content'], client.token)
    expect(result.status).toBe(401)
  })

  it('pagination totals reflect the scoped set and page 2 is reachable by id', async () => {
    const seeded: string[] = []
    for (let index = 0; index < 26; index++)
      seeded.push(
        await seedContent({
          site: siteA,
          publication: publicationA,
          status: 'published',
          label: `page-${index}`,
        }),
      )
    // Out-of-scope noise: published site-A content without the publication
    // and everything on site B must not inflate this credential's totals.
    await seedContent({ site: siteA, status: 'published', label: 'a-nopub' })
    const scoped = await makeClient({
      name: `paged-${suffix}`,
      site: siteA,
      publication: publicationA,
      scopes: ['content.read'],
    })
    const page1 = await call('GET', ['content'], scoped.token, { query: '?page=1&limit=25' })
    expect(page1.status).toBe(200)
    expect(page1.json?.pagination?.total).toBe(26)
    expect(page1.json?.pagination?.total_pages).toBe(2)
    expect(page1.json?.data).toHaveLength(25)
    const page2 = await call('GET', ['content'], scoped.token, { query: '?page=2&limit=25' })
    expect(page2.json?.data).toHaveLength(1)
    const page2Id = String(page2.json?.data?.[0]?.id)
    expect(seeded).toContain(page2Id)
    const one = await call('GET', ['content', page2Id], scoped.token)
    expect(one.status).toBe(200)
    expect(String(one.json?.data?.id)).toBe(page2Id)
    const allIds = [...page1.json.data, ...page2.json.data].map((doc: any) => String(doc.id))
    expect(allIds).not.toContain(siteBPublishedId)
  })

  it('write rate limit returns 429 at the configured cap (30/min)', async () => {
    const client = await makeClient({
      name: `ratelimit-${suffix}`,
      site: siteA,
      scopes: FULL_SCOPES,
    })
    const statuses: number[] = []
    for (let index = 0; index < 34; index++) {
      const result = await call('POST', ['content'], client.token, {
        body: {
          title: `Rate ${index} ${suffix}`,
          slug: `rate-${index}-${suffix}`,
          canonical_path: `/rate/${index}-${suffix}`,
        },
        key: `rate-${index}-${suffix}`,
      })
      statuses.push(result.status)
    }
    expect(statuses.filter((status) => status === 201)).toHaveLength(30)
    expect(statuses.filter((status) => status === 429).length).toBeGreaterThanOrEqual(1)
    expect(fullClientId).toBeTruthy()
  })
})
