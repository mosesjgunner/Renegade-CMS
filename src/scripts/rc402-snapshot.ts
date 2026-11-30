/**
 * RC4-02 backup/restore proof: snapshot the seeded scratch source
 * install before backup. Records, into the fixture JSON the restore
 * verification suite later asserts against:
 * - per-collection record counts for the sentinel collections,
 * - one sentinel member (id + email), one sentinel published content
 *   record (id + slug + hero media id), and that hero media asset
 *   (id + storage location),
 * - a sentinel media FILE written into MEDIA_DIR with known bytes
 *   (the operational backup's media tar captures the whole directory,
 *   so file survival is part of the round trip), with its sha256.
 *
 * Refuses to run against any database whose name does not contain
 * "rc402" — scratch databases only.
 *
 * Env: DATABASE_URL, MEDIA_DIR, RC402_FIXTURE (output path).
 */
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { getPayload } from 'payload'

import config from '../payload.config'

export const RC402_SENTINEL_COLLECTIONS = [
  'sites',
  'members',
  'profiles',
  'spaces',
  'publications',
  'content',
  'media-assets',
  'media-usages',
] as const

export const RC402_SENTINEL_FILE = 'rc402-sentinel.bin'
export const RC402_SENTINEL_BYTES = Buffer.from(
  'renegade-rc402-backup-restore-sentinel\n'.repeat(64),
)

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL ?? ''
  if (!databaseUrl.includes('rc402')) {
    throw new Error(
      `rc402-snapshot refuses a non-rc402 database: ${databaseUrl.replace(/:[^:@/]+@/, ':***@')}`,
    )
  }
  const mediaDir = process.env.MEDIA_DIR
  const fixturePath = process.env.RC402_FIXTURE
  if (!mediaDir || !fixturePath)
    throw new Error('Set MEDIA_DIR and RC402_FIXTURE for the rc402 snapshot.')

  const payload = await getPayload({ config })
  try {
    const counts: Record<string, number> = {}
    for (const collection of RC402_SENTINEL_COLLECTIONS) {
      const result = await payload.count({
        collection: collection as never,
        overrideAccess: true,
      } as never)
      counts[collection] = (result as { totalDocs: number }).totalDocs
    }
    const members = await payload.find({
      collection: 'members' as never,
      limit: 1,
      depth: 0,
      overrideAccess: true,
      sort: 'createdAt',
    } as never)
    const member = (members as unknown as { docs: Array<Record<string, unknown>> }).docs[0]
    if (!member) throw new Error('Snapshot found no member in the seeded source install.')
    const contents = await payload.find({
      collection: 'content' as never,
      limit: 1,
      depth: 0,
      overrideAccess: true,
      sort: 'createdAt',
      where: { status: { equals: 'published' } },
    } as never)
    const content = (contents as unknown as { docs: Array<Record<string, unknown>> }).docs[0]
    if (!content) throw new Error('Snapshot found no published content in the seeded source.')
    const heroMediaId = String(content.heroMedia ?? '')
    if (!heroMediaId) throw new Error('Snapshot sentinel content has no hero media reference.')
    const media = await payload.findByID({
      collection: 'media-assets' as never,
      id: heroMediaId,
      depth: 0,
      overrideAccess: true,
    } as never)

    await mkdir(mediaDir, { recursive: true })
    await writeFile(path.join(mediaDir, RC402_SENTINEL_FILE), RC402_SENTINEL_BYTES)
    const fixture = {
      counts,
      member: { id: String(member.id), email: String(member.email) },
      content: {
        id: String(content.id),
        slug: String(content.slug),
        heroMediaId,
      },
      media: {
        id: heroMediaId,
        storageLocation: String(
          (media as unknown as Record<string, unknown>).storageLocation ?? '',
        ),
      },
      sentinelFile: {
        name: RC402_SENTINEL_FILE,
        sha256: createHash('sha256').update(RC402_SENTINEL_BYTES).digest('hex'),
        bytes: RC402_SENTINEL_BYTES.length,
      },
    }
    await mkdir(path.dirname(fixturePath), { recursive: true })
    await writeFile(fixturePath, `${JSON.stringify(fixture, null, 2)}\n`)
    console.log(`rc402-snapshot: fixture written to ${fixturePath}`)
  } finally {
    await payload.db.destroy?.()
  }
  process.exit(0)
}

if (process.argv[1]?.endsWith('rc402-snapshot.ts'))
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
