/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * HARD-09 RESTORE VERIFICATION. This suite runs against the RESTORED
 * scratch database (hard09_restore) + restored media directory
 * produced by scripts/hard09-dr-proof.sh: a seeded scratch source
 * (hard09_source) was backed up with the shipped host-native
 * operational backup flow, the source database and media directory
 * were then WIPED (database dropped, media deleted), and the content
 * was restored from the backup set alone into a separate empty
 * database (pg_restore + media untar), mirroring
 * src/scripts/operational-restore.ts's restore steps.
 *
 * It skips itself against any database whose name does not contain
 * "hard09_restore" (so the canonical shared integration run stays
 * green); the proof script runs it for real against the restored
 * scratch install.
 *
 * Assertions: every snapshot sentinel survived the round trip —
 * collection counts, site identity, member, published content with
 * its hero media reference resolving, the sentinel order (when the
 * source chain accepted one), queued-job state, the sentinel media
 * file byte-identical in the restored media directory, the search
 * projection still answering for the sentinel content, and the
 * full-table fidelity map (row count + row-hash for every public
 * table) recomputed against the restored database and equal to the
 * source map — except the tables the backup itself legitimately
 * excludes (`live_destination_credentials` row data) or rewrites
 * (the backup-status sidecar lives in the media dir, not the DB).
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { tableFidelityMap } from '../../src/scripts/hard09-snapshot'

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const FIXTURE_PATH = path.resolve(process.env.HARD09_FIXTURE ?? 'scratch/hard09/fixture.json')
const MEDIA_DIR = process.env.MEDIA_DIR ?? ''
const isHard09RestoreDb = (process.env.DATABASE_URL ?? '').includes('hard09_restore')

let payload: Payload
let fixture: any

beforeAll(async () => {
  if (!isHard09RestoreDb) return
  fixture = JSON.parse(await readFile(FIXTURE_PATH, 'utf8'))
  payload = await getPayload({ config })
}, 180_000)

describe.skipIf(!isHard09RestoreDb)('HARD-09 backup/restore round trip (host-native)', () => {
  it('restores every sentinel collection at its snapshot count', async () => {
    for (const [collection, expected] of Object.entries(fixture.counts)) {
      const result = await payload.count({
        collection: collection as never,
        overrideAccess: true,
      } as never)
      expect((result as { totalDocs: number }).totalDocs, collection).toBe(expected)
    }
  })

  it('restores the site identity (id, origin, theme)', async () => {
    const site = await payload.findByID({
      collection: 'sites' as never,
      id: fixture.site.id,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(String((site as unknown as Record<string, unknown>).slug)).toBe(fixture.site.slug)
    const { resolveSiteSettings } = await import('../../src/modules/core/site-settings')
    const settings = await resolveSiteSettings(payload as never)
    expect(String(settings.canonicalOrigin ?? '')).toBe(fixture.site.canonicalOrigin)
    expect(String(settings.themeId ?? '')).toBe(fixture.site.themeId)
  })

  it('restores the sentinel member', async () => {
    const member = await payload.findByID({
      collection: 'members' as never,
      id: fixture.member.id,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(String((member as unknown as Record<string, unknown>).email)).toBe(fixture.member.email)
  })

  it('restores published content with its hero media reference resolving', async () => {
    const content = await payload.findByID({
      collection: 'content' as never,
      id: fixture.content.id,
      depth: 0,
      overrideAccess: true,
    } as never)
    const doc = content as unknown as Record<string, unknown>
    expect(String(doc.slug)).toBe(fixture.content.slug)
    expect(String(doc.heroMedia)).toBe(fixture.content.heroMediaId)
    const media = await payload.findByID({
      collection: 'media-assets' as never,
      id: fixture.content.heroMediaId,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(String((media as unknown as Record<string, unknown>).storageLocation ?? '')).toBe(
      fixture.media.storageLocation,
    )
  })

  it('restores the sentinel order when the source chain created one', async () => {
    if (!fixture.order) return
    const order = await payload.findByID({
      collection: 'orders' as never,
      id: fixture.order.id,
      depth: 0,
      overrideAccess: true,
    } as never)
    const doc = order as unknown as Record<string, unknown>
    expect(String(doc.orderNumber)).toBe(fixture.order.orderNumber)
    expect(String(doc.amountMinor)).toBe(fixture.order.amountMinor)
    expect(String(doc.state)).toBe(fixture.order.state)
  })

  it('restores queued-job state at its snapshot count', async () => {
    const queued = await payload.count({
      collection: 'payload-jobs' as never,
      overrideAccess: true,
      where: { completedAt: { exists: false } },
    } as never)
    expect((queued as { totalDocs: number }).totalDocs).toBe(fixture.queuedJobs)
  })

  it('restores the sentinel media file byte-identically', async () => {
    const bytes = await readFile(path.join(MEDIA_DIR, fixture.sentinelFile.name))
    expect(bytes.length).toBe(fixture.sentinelFile.bytes)
    expect(sha256(bytes)).toBe(fixture.sentinelFile.sha256)
  })

  it('matches the full-table fidelity map of the source at backup time', async () => {
    // Declared before the search test on purpose: that test rebuilds
    // the projection, which rewrites search_documents.indexed_at.
    // Fidelity is judged on the restored state exactly as the restore
    // left it.
    const restored = await tableFidelityMap(process.env.DATABASE_URL ?? '')
    const expected: Record<string, { count: number; hash: string }> = fixture.tables
    const names = new Set([...Object.keys(expected), ...Object.keys(restored)])
    const mismatches: string[] = []
    for (const name of names) {
      // pg_dump runs with --exclude-table-data for this table by
      // design: its rows never enter an archive (see
      // docs/OPERATIONAL_BACKUP.md, live destination warning).
      if (name === 'live_destination_credentials') continue
      const before = expected[name]
      const after = restored[name]
      if (!before || !after || before.count !== after.count || before.hash !== after.hash)
        mismatches.push(
          `${name}: source ${before ? `${before.count}/${before.hash}` : 'absent'} != restored ${after ? `${after.count}/${after.hash}` : 'absent'}`,
        )
    }
    expect(mismatches).toEqual([])
  })

  it('answers search from the restored projection and rebuilds it identically', async () => {
    // The snapshot made the sentinel content discoverable and rebuilt
    // the projection on the source, so the backup carries a real
    // search index row for it (fixture.searchRows). The restored
    // projection must answer for the sentinel content, and the plan's
    // "search rebuild" check must reproduce the same result set from
    // the restored content alone.
    expect(fixture.searchRows).toBeGreaterThan(0)
    const content = await payload.findByID({
      collection: 'content' as never,
      id: fixture.content.id,
      depth: 0,
      overrideAccess: true,
    } as never)
    const title = String((content as unknown as Record<string, unknown>).title ?? '')
    const term = title.split(/\s+/).filter(Boolean).pop() ?? fixture.content.slug
    const { querySearchProjection, rebuildSearchProjection } = await import(
      '../../src/modules/public/search-projection'
    )
    const ask = async () =>
      (await querySearchProjection(
        payload as never,
        {
          siteId: fixture.site.id,
          query: term,
          pageSize: 10,
        } as never,
      )) as { hits: Array<Record<string, unknown>>; total: number }
    const before = await ask()
    expect(before.total).toBeGreaterThan(0)
    expect(before.hits.some((hit) => String(hit.id ?? '') === fixture.content.id)).toBe(true)
    await rebuildSearchProjection(payload as never, fixture.site.id)
    const after = await ask()
    expect(after.total).toBe(before.total)
    expect(after.hits.some((hit) => String(hit.id ?? '') === fixture.content.id)).toBe(true)
  })
})
