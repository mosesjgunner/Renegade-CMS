/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-02 (audit A04) against real Payload + Postgres: merging a portable
 * manifest into an existing site whose publication slug is already held
 * must (a) be named by the read-only preflight before any write, with the
 * dependent section in its cascade set, and (b) surface in the live
 * import's failedRows ONLY as named findings — never as raw database
 * error text ('duplicate key', 'violates unique constraint',
 * 'foreign key'). The colliding publication still fails, exactly as it
 * did before preflight existed; only the surfacing changes.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { createPortableManifest } from '../../src/modules/portability/contracts'
import {
  importPortableManifest,
  preflightPortableManifest,
  type PortableStore,
} from '../../src/modules/portability/workflow'
import { seed } from '../../src/scripts/seed'

let payload: Payload
let site: any
let existingPublication: any
const runId = randomUUID().slice(0, 8)
const publicationSlug = `rc402-daily-${runId}`
const sourcePublicationId = randomUUID()
const sourceSectionId = randomUUID()

const store: PortableStore = {
  read: async (collection, id) =>
    (await payload
      .findByID({ collection: collection as never, id, depth: 0, overrideAccess: true })
      .catch(() => null)) as Record<string, unknown> | null,
  list: async (collection) => {
    const scoped = await payload.find({
      collection: collection as never,
      where: { site: { equals: site.id } } as never,
      depth: 0,
      pagination: false,
      limit: 0,
      overrideAccess: true,
    })
    return scoped.docs.map((doc: any) => ({
      id: String(doc.id),
      data: doc as Record<string, unknown>,
    }))
  },
  write: async (collection, id, data) => {
    const existing = await payload
      .findByID({ collection: collection as never, id, depth: 0, overrideAccess: true })
      .catch(() => null)
    if (existing) {
      await payload.update({
        collection: collection as never,
        id,
        data: data as never,
        overrideAccess: true,
      })
      return 'updated'
    }
    await payload.create({
      collection: collection as never,
      data: data as never,
      overrideAccess: true,
    })
    return 'created'
  },
}

const manifest = () =>
  createPortableManifest({
    createdAt: new Date().toISOString(),
    records: [
      {
        collection: 'publications',
        id: sourcePublicationId,
        data: {
          site: '',
          name: 'Incoming Daily',
          slug: publicationSlug,
          status: 'active',
          visibility: 'public',
        },
      },
      {
        collection: 'sections',
        id: sourceSectionId,
        data: {
          site: '',
          publication: sourcePublicationId,
          name: 'News',
          slug: `rc402-news-${runId}`,
        },
      },
    ],
    media: [],
  })

beforeAll(async () => {
  payload = await getPayload({ config })
  await seed(payload)
  site = await payload.create({
    collection: 'sites',
    data: {
      name: `RC4-02 Preflight ${runId}`,
      slug: `rc402-${runId}`,
      lifecycle: 'active',
    } as never,
    overrideAccess: true,
  } as never)
  existingPublication = await payload.create({
    collection: 'publications',
    data: {
      site: site.id,
      name: 'Existing Daily',
      slug: publicationSlug,
      status: 'active',
      visibility: 'public',
    } as never,
    overrideAccess: true,
  } as never)
  expect(existingPublication).toBeTruthy()
}, 180_000)

afterAll(async () => {
  await payload?.db.destroy?.()
})

describe('RC4-02 portability preflight (real Payload)', () => {
  it('preflight names the publication slug collision and its dependent section', async () => {
    const built = manifest()
    const records = built.records.map((record) => ({
      ...record,
      data: { ...record.data, site: String(site.id) },
    }))
    const withSite = createPortableManifest({
      createdAt: built.createdAt,
      records,
      media: [],
    })
    const report = await preflightPortableManifest(withSite, store)
    const finding = report.findings.find((entry) => entry.class === 'slug-collision')
    expect(finding).toMatchObject({
      collection: 'publications',
      sourceId: `publications/${sourcePublicationId}`,
      heldBy: String(existingPublication.id),
    })
    expect(finding?.dependents).toContain(`sections/${sourceSectionId}`)
    expect(report.blockedBy[`sections/${sourceSectionId}`]).toContain(
      'blocked-by-collision: publications/',
    )
  })

  it('live import fails the collision + dependent with named findings only, no raw DB text', async () => {
    const built = manifest()
    const records = built.records.map((record) => ({
      ...record,
      data: { ...record.data, site: String(site.id) },
    }))
    const withSite = createPortableManifest({
      createdAt: built.createdAt,
      records,
      media: [],
    })
    const report = await importPortableManifest(withSite, store, {
      runId: `rc402-${runId}`,
      dryRun: false,
    })
    expect(report.preflight.collisions[`publications/${sourcePublicationId}`]).toContain(
      'slug-collision',
    )
    expect(report.failedRows.map((row) => row.sourceId).sort()).toEqual(
      [`publications/${sourcePublicationId}`, `sections/${sourceSectionId}`].sort(),
    )
    const allMessages = report.failedRows.map((row) => row.message).join('\n')
    expect(allMessages).not.toMatch(/duplicate key|violates unique constraint|foreign key/i)
    expect(report.failedRows.find((row) => row.collection === 'sections')?.message).toContain(
      'blocked-by-collision: publications/',
    )
    // The existing publication is untouched and no second row took its slug.
    const after = await payload.find({
      collection: 'publications',
      where: {
        and: [{ site: { equals: site.id } }, { slug: { equals: publicationSlug } }],
      },
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(after.docs).toHaveLength(1)
    expect(String((after.docs[0] as any).id)).toBe(String(existingPublication.id))
  })
})
