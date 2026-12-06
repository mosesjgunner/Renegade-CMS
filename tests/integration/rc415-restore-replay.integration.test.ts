/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-15 BACKUP → RESTORE → JOURNEY-REPLAY verification. This suite
 * runs against the RESTORED scratch install produced by
 * scripts/rc415-journey-restore-proof.sh: a seeded scratch source
 * (rc415_source) ran a real creator journey (author → review →
 * publish, via src/scripts/rc415-journey-snapshot.ts), was backed up
 * with the operational backup's own primitives, the source database
 * and media directory were then WIPED (database dropped, media
 * deleted), and the install was restored from the backup set alone
 * (pg_restore + media untar).
 *
 * It skips itself unless BOTH hold: the database name contains
 * "rc415" AND the proof script's fixture exists (RC415_FIXTURE or
 * the default scratch path). The canonical shared integration run —
 * whose acceptance database is also named rc415* — therefore skips
 * it; the proof script runs it for real against the restored
 * install, with the fixture it just produced.
 *
 * Assertions: the snapshot sentinels survived the round trip —
 * collection counts, a member, the sentinel media file
 * byte-identical — AND the journey replays on the restored install:
 * the journey article is still published and its public readback
 * (loadPublishedArticleByPath, the resolver the frontend uses)
 * returns the body marker on the restored database.
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { loadPublishedArticleByPath } from '../../src/modules/editorial/persistence'

const FIXTURE_PATH = path.resolve(process.env.RC415_FIXTURE ?? 'scratch/rc415/fixture.json')
const isRc415Db = (process.env.DATABASE_URL ?? '').includes('rc415')
const runnable = isRc415Db && existsSync(FIXTURE_PATH)

let payload: Payload
let fixture: any

beforeAll(async () => {
  if (!runnable) return
  fixture = JSON.parse(await readFile(FIXTURE_PATH, 'utf8'))
  payload = await getPayload({ config })
}, 180_000)

describe.skipIf(!runnable)('RC4-15 backup/restore round trip + journey replay', () => {
  it('restores every sentinel collection at its snapshot count', async () => {
    for (const [collection, expected] of Object.entries(fixture.counts)) {
      const result = await payload.count({
        collection: collection as never,
        overrideAccess: true,
      } as never)
      expect((result as { totalDocs: number }).totalDocs, collection).toBe(expected)
    }
  })

  it('restores the sentinel member (membership intact)', async () => {
    const member = await payload.findByID({
      collection: 'members' as never,
      id: fixture.member.id,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(member).toBeTruthy()
    expect(String((member as any).email)).toBe(fixture.member.email)
  })

  it('restores the sentinel media file byte-identical', async () => {
    const mediaDir = process.env.MEDIA_DIR ?? ''
    const bytes = await readFile(path.join(mediaDir, fixture.sentinelFile.name))
    expect(bytes.length).toBe(fixture.sentinelFile.bytes)
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(fixture.sentinelFile.sha256)
  })

  it('journey replay: the journey article is published and readable on the restored install', async () => {
    const content = await payload.findByID({
      collection: 'content' as never,
      id: fixture.journey.contentId,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(content).toBeTruthy()
    expect(String((content as any).slug)).toBe(fixture.journey.slug)
    expect(String((content as any).status)).toBe('published')

    const readback = await loadPublishedArticleByPath(payload, {
      siteId: fixture.journey.siteId,
      path: fixture.journey.path,
    })
    expect(readback.preview).toBe(false)
    expect(readback.bodyText).toContain(fixture.journey.bodyMarker)
  })
})
