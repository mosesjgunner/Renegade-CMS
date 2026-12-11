import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import config from '../../src/payload.config'
import {
  GET as catalogImportAccess,
  POST as stageCatalogImportRequest,
} from '../../src/app/(frontend)/api/creator-studio/catalog-import/route'
import { issueCsrfToken, MEMBER_CSRF_COOKIE } from '../../src/modules/identity/member-identity'
import type { CatalogManifest } from '../../src/modules/creator-catalog/contracts'
import {
  applyCatalogImport,
  catalogSearchProjection,
  exportCatalogManifest,
  listPublicCatalog,
  stageCatalogImport,
} from '../../src/modules/creator-catalog/service'
import {
  buildRc2World,
  loginAsMember,
  teardownRc2World,
  type Rc2Principal,
  type Rc2World,
} from '../fixtures/rc2-world'

let payload: Payload
let world: Rc2World
const manifest: CatalogManifest = {
  formatVersion: 1,
  source: 'synthetic-20-year-career',
  series: Array.from({ length: 3 }, (_, show) => ({
    sourceId: 'show-' + show,
    title: 'Show ' + show,
    items: Array.from({ length: 80 }, (_, item) => ({
      sourceId: 'work-' + item,
      title: 'Show ' + show + ' / ' + (2007 + Math.floor(item / 4)) + ' / work ' + item,
      kind: ['article', 'video', 'audio', 'gallery'][item % 4]!,
      season: 1 + Math.floor(item / 4),
      position: 1 + (item % 4),
      accessPolicy: item === 79 ? 'member' : 'free',
      listingPolicy: item === 78 ? 'unlisted' : 'listed',
    })),
  })),
}

beforeAll(async () => {
  payload = await getPayload({ config })
  world = await buildRc2World(payload)
}, 240000)

afterAll(async () => {
  if (world) await teardownRc2World(payload, world)
  await payload?.db.destroy?.()
})

describe('V1-16 disposable catalog service prototype', () => {
  const owner = () => ({
    siteId: world.siteA.siteId,
    actorMemberId: world.siteA.owner.memberId,
  })

  async function intakeRequest(principal: Rc2Principal, body?: unknown) {
    const { headers } = await loginAsMember(payload, principal)
    headers.set('host', world.siteA.host)
    headers.set('origin', world.siteA.origin)
    const csrf = issueCsrfToken()
    headers.set('cookie', `${headers.get('cookie')}; ${MEMBER_CSRF_COOKIE}=${csrf}`)
    headers.set('x-member-csrf', csrf)
    return new Request(world.siteA.origin + '/api/creator-studio/catalog-import', {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  }

  it('stages a 240-work manifest through Studio, then applies, replays and exports it', async () => {
    const actor = owner()
    expect((await catalogImportAccess(await intakeRequest(world.siteA.owner))).status).toBe(204)
    const response = await stageCatalogImportRequest(
      await intakeRequest(world.siteA.owner, manifest),
    )
    const started = await response.json()
    expect(response.status, JSON.stringify(started)).toBe(201)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    const repeat = await stageCatalogImportRequest(await intakeRequest(world.siteA.owner, manifest))
    expect(repeat.status).toBe(200)
    expect(await repeat.json()).toMatchObject({ runId: started.runId, replayed: true })
    const ordinary = await stageCatalogImportRequest(
      await intakeRequest(world.siteA.member, manifest),
    )
    expect(ordinary.status).toBe(403)
    expect(await ordinary.json()).not.toHaveProperty('runId')
    expect(started.classification.counts).toEqual({ ready: 240, review: 0, blocked: 0 })
    expect(await listPublicCatalog(payload, { siteId: actor.siteId, viewer: {} })).toEqual([])

    const run = { ...actor, runId: started.runId }
    expect(await applyCatalogImport(payload, { ...run, maxItems: 80 })).toMatchObject({
      state: 'partially-applied',
      created: 80,
      remaining: 160,
    })
    expect(await applyCatalogImport(payload, run)).toMatchObject({
      state: 'applied',
      created: 160,
      skipped: 80,
      remaining: 0,
    })
    expect(await applyCatalogImport(payload, run)).toMatchObject({
      created: 0,
      updated: 0,
      skipped: 240,
    })

    const exported = await exportCatalogManifest(payload, actor)
    expect(exported.series.map((series) => series.items.length)).toEqual([80, 80, 80])

    const siteId = actor.siteId
    const list = await listPublicCatalog(payload, { siteId, viewer: {} })
    expect(list.map((series) => series.items.length)).toEqual([78, 78, 78])
    const results = await catalogSearchProjection(payload, { siteId, viewer: {}, query: '2026' })
    expect(results.entries).toHaveLength(6)
    expect(results.facets).toEqual({ article: 3, video: 3 })
    const entitled = await catalogSearchProjection(payload, {
      siteId,
      viewer: { memberId: world.siteA.member.memberId, entitled: true },
      query: '2026',
    })
    expect(entitled.entries).toHaveLength(9)
    expect(entitled.facets).toEqual({ article: 3, video: 3, gallery: 3 })
    const other = await listPublicCatalog(payload, { siteId: world.siteB.siteId, viewer: {} })
    expect(other).toEqual([])
  })

  it('should hide an existing entry after its owner stages and applies a policy-only edit', async () => {
    const actor = owner()
    const series = manifest.series[0]!
    const item = series.items[0]!
    const revised = await stageCatalogImport(payload, {
      ...actor,
      manifest: {
        ...manifest,
        series: [{ ...series, items: [{ ...item, accessPolicy: 'member' }] }],
      },
    })
    const applied = await applyCatalogImport(payload, { ...actor, runId: revised.runId })
    const anonymous = await catalogSearchProjection(payload, {
      siteId: actor.siteId,
      viewer: {},
      query: item.title,
    })
    console.log(
      JSON.stringify({
        verdict: revised.classification.items[0]?.state,
        updated: applied.updated,
        anonymousResults: anonymous.entries.length,
      }),
    )
    expect(anonymous.entries).toHaveLength(0)
  })
})
