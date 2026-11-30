/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-02 BACKUP/RESTORE ROUND-TRIP verification. This suite runs
 * against the RESTORED scratch install produced by
 * scripts/rc402-backup-restore-proof.sh: a seeded scratch source
 * (rc402_source) was backed up with the operational backup's own
 * primitives, the source database and media directory were then
 * WIPED (database dropped, media deleted), and the install was
 * restored from the backup set alone (pg_restore + media untar).
 *
 * It skips itself against any database whose name does not contain
 * "rc402" (so the canonical shared integration run stays green); the
 * proof script runs it for real against the restored scratch install.
 *
 * Assertions: the snapshot sentinels survived the round trip —
 * collection counts, a member, published content with its hero media
 * reference resolving, the media asset record, and a sentinel media
 * file byte-identical in the restored media directory.
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'

const FIXTURE_PATH = path.resolve(process.env.RC402_FIXTURE ?? 'scratch/rc402/fixture.json')
const isRc402Db = (process.env.DATABASE_URL ?? '').includes('rc402')

let payload: Payload
let fixture: any

beforeAll(async () => {
  if (!isRc402Db) return
  fixture = JSON.parse(await readFile(FIXTURE_PATH, 'utf8'))
  payload = await getPayload({ config })
}, 180_000)

describe.skipIf(!isRc402Db)('RC4-02 backup/restore round trip (pg_dump + media restore)', () => {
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

  it('restores the sentinel content with its hero media reference resolving', async () => {
    const content = await payload.findByID({
      collection: 'content' as never,
      id: fixture.content.id,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(content).toBeTruthy()
    expect(String((content as any).slug)).toBe(fixture.content.slug)
    expect(String((content as any).heroMedia)).toBe(fixture.content.heroMediaId)
    const media = await payload.findByID({
      collection: 'media-assets' as never,
      id: fixture.media.id,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(media).toBeTruthy()
    expect(String((media as any).storageLocation)).toBe(fixture.media.storageLocation)
  })

  it('restores the sentinel media file byte-identical', async () => {
    const mediaDir = process.env.MEDIA_DIR ?? ''
    const bytes = await readFile(path.join(mediaDir, fixture.sentinelFile.name))
    expect(bytes.length).toBe(fixture.sentinelFile.bytes)
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(fixture.sentinelFile.sha256)
  })
})
