/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SITE-02 PX-15 (CX-01 fold) — layout trash/restore against the real
 * store.
 *
 * Editorial content has always had soft trash (retention tombstone,
 * history kept); layouts only had the safeguarded hard delete. This
 * fixture proves the new path end to end:
 *  - a published layout is anonymously readable (collection access);
 *  - after trash, the anonymous read returns nothing, the render gate
 *    refuses it, and discovery excludes it — while staff reads still
 *    see the record with blocks and revision history intact;
 *  - restore returns it to anonymous readability exactly as it was;
 *  - a manual-burn layout is likewise excluded from anonymous reads.
 *
 * Dedicated database (px15_release_acceptance) so parallel lanes do
 * not contend on the shared acceptance DB.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

process.env.DATABASE_URL =
  process.env.DATABASE_URL?.replace(/\/[^/]+$/, '/px15_release_acceptance') ??
  'postgres://renegade:renegade-local-dev@127.0.0.1:5432/px15_release_acceptance'
process.env.DATABASE_URI = process.env.DATABASE_URL

const { default: config } = await import('../../src/payload.config')
const { getPayload } = await import('payload')
const { migrations } = await import('../../src/migrations')
const { setLayoutTrashed } = await import('../../src/modules/presentation/composition')
const { canRenderPublic, canDiscoverPublic } = await import('../../src/modules/public/contracts')

let payload: Payload
let siteId: string
let layoutId: string
const suffix = randomUUID().slice(0, 8)

const anonymousFind = () =>
  payload.find({
    collection: 'page-layouts',
    where: { and: [{ path: { equals: `/px15-trash-${suffix}` } }] },
    overrideAccess: false,
    depth: 0,
  } as never) as Promise<{ docs: any[] }>

beforeAll(async () => {
  payload = await getPayload({ config })
  const db = payload.db as Payload['db'] & {
    migrate: (args: { migrations: typeof migrations }) => Promise<void>
  }
  await db.migrate({ migrations })

  const site = (await payload.create({
    collection: 'sites',
    data: { name: `PX-15 Trash Site ${suffix}`, slug: `px15-${suffix}`, status: 'active' },
    overrideAccess: true,
  } as never)) as any
  siteId = String(site.id)

  const layout = (await payload.create({
    collection: 'page-layouts',
    data: {
      site: siteId,
      name: 'Trash fixture page',
      path: `/px15-trash-${suffix}`,
      themeId: 'neutral-starter',
      surface: 'page',
      slot: 'main',
      layoutVersion: 1,
      status: 'published',
      visibility: 'public',
      blocks: [
        {
          id: 'block-hero',
          component: 'publisher.hero',
          componentVersion: 1,
          props: { title: 'A page that will be trashed' },
        },
      ],
      unknownBlocks: [],
      revision: 1,
      revisionHistory: [
        { revision: 1, blocks: [], action: 'created', savedAt: new Date().toISOString() },
      ],
    },
    overrideAccess: true,
  } as never)) as any
  layoutId = String(layout.id)
})

afterAll(async () => {
  // The dedicated acceptance database is disposable (the CX-03
  // pattern): no record cleanup, just release the connection.
  await payload?.db.destroy?.()
})

describe('PX-15 — layout trash/restore', () => {
  it('a published layout is anonymously readable and renderable', async () => {
    const found = await anonymousFind()
    expect(found.docs).toHaveLength(1)
    expect(canRenderPublic(found.docs[0] as never)).toBe(true)
    expect(canDiscoverPublic(found.docs[0] as never)).toBe(true)
  })

  it('trash removes it from anonymous reads, rendering and discovery — staff keep the record', async () => {
    const result = await setLayoutTrashed(payload, { layoutId, trashed: true })
    expect(result).toEqual({ id: layoutId, trashed: true })

    const found = await anonymousFind()
    expect(found.docs).toHaveLength(0)

    const staffRead = (await payload.findByID({
      collection: 'page-layouts',
      id: layoutId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(staffRead.retentionMode).toBe('tombstone')
    expect(staffRead.removeFromDiscovery).toBe(true)
    expect(canRenderPublic(staffRead as never)).toBe(false)
    expect(canDiscoverPublic(staffRead as never)).toBe(false)
    // Nothing was destroyed: blocks and revision history survive.
    expect(staffRead.blocks).toHaveLength(1)
    expect(staffRead.blocks[0].props.title).toBe('A page that will be trashed')
    expect(staffRead.revisionHistory).toHaveLength(1)
    expect(staffRead.status).toBe('published')
  })

  it('restore returns the layout to anonymous readability exactly as it was', async () => {
    const result = await setLayoutTrashed(payload, { layoutId, trashed: false })
    expect(result).toEqual({ id: layoutId, trashed: false })

    const found = await anonymousFind()
    expect(found.docs).toHaveLength(1)
    expect(found.docs[0].retentionMode).toBe('permanent')
    expect(found.docs[0].removeFromDiscovery).toBe(false)
    expect(canRenderPublic(found.docs[0] as never)).toBe(true)
  })

  it('a manual-burn layout is excluded from anonymous reads too', async () => {
    await payload.update({
      collection: 'page-layouts',
      id: layoutId,
      data: { retentionMode: 'manual-burn' },
      overrideAccess: true,
    } as never)
    const found = await anonymousFind()
    expect(found.docs).toHaveLength(0)
    await payload.update({
      collection: 'page-layouts',
      id: layoutId,
      data: { retentionMode: 'permanent' },
      overrideAccess: true,
    } as never)
    expect((await anonymousFind()).docs).toHaveLength(1)
  })
})
