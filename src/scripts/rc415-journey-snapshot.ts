/**
 * RC4-15 journey/restore proof: drive a real (if small) creator
 * journey on the seeded scratch source install, then snapshot the
 * sentinels the restore verification suite later asserts against.
 *
 * The journey: on the fixture-seeded site, an author creates an
 * article, it passes editorial review, and it is published through
 * the real workflow + scheduler contract (the same functions
 * rc404-publishing-journeys proves). The article's public readback
 * via loadPublishedArticleByPath must succeed BEFORE the snapshot is
 * written — the snapshot only records a journey that actually ran.
 *
 * Snapshot contents (fixture JSON):
 * - per-collection record counts for the sentinel collections,
 * - one sentinel member (id + email),
 * - the journey article (content id, slug, canonical path, site id,
 *   body marker) — created by this script, not by the seed,
 * - a sentinel media FILE written into MEDIA_DIR with known bytes
 *   (the operational backup's media tar captures the whole
 *   directory, so file survival is part of the round trip), with
 *   its sha256.
 *
 * Refuses to run against any database whose name does not contain
 * "rc415" — scratch databases only.
 *
 * Env: DATABASE_URL, MEDIA_DIR, RC415_FIXTURE (output path).
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { getPayload } from 'payload'

import config from '../payload.config'
import {
  createEditorialArticle,
  decideEditorialReview,
  loadPublishedArticleByPath,
  publishScheduledArticle,
  requestEditorialReview,
  scheduleEditorialPublication,
} from '../modules/editorial/persistence'

export const RC415_SENTINEL_COLLECTIONS = [
  'sites',
  'members',
  'profiles',
  'spaces',
  'publications',
  'content',
  'media-assets',
  'media-usages',
] as const

export const RC415_SENTINEL_FILE = 'rc415-sentinel.bin'
export const RC415_SENTINEL_BYTES = Buffer.from(
  'renegade-rc415-journey-restore-sentinel\n'.repeat(64),
)
export const RC415_BODY_MARKER = 'RC415 journey body marker — restored readback must find this.'

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL ?? ''
  if (!databaseUrl.includes('rc415')) {
    throw new Error(
      `rc415-journey-snapshot refuses a non-rc415 database: ${databaseUrl.replace(/:[^:@/]+@/, ':***@')}`,
    )
  }
  const mediaDir = process.env.MEDIA_DIR
  const fixturePath = process.env.RC415_FIXTURE
  if (!mediaDir || !fixturePath)
    throw new Error('Set MEDIA_DIR and RC415_FIXTURE for the rc415 snapshot.')

  const payload = await getPayload({ config })
  try {
    // The seeded demo world: first site + its publication.
    const sites = await payload.find({
      collection: 'sites' as never,
      limit: 1,
      depth: 0,
      overrideAccess: true,
      sort: 'createdAt',
    } as never)
    const site = (sites as unknown as { docs: Array<Record<string, unknown>> }).docs[0]
    if (!site) throw new Error('Snapshot found no site in the seeded source install.')
    const siteId = String(site.id)
    const publications = await payload.find({
      collection: 'publications' as never,
      limit: 1,
      depth: 0,
      overrideAccess: true,
      where: { site: { equals: siteId } },
    } as never)
    const publication = (publications as unknown as { docs: Array<Record<string, unknown>> })
      .docs[0]
    if (!publication) throw new Error('Snapshot found no publication for the seeded site.')

    // The journey: author → review → publish, on the seeded install.
    const suffix = randomUUID().slice(0, 8)
    const slug = `rc415-journey-${suffix}`
    const articlePath = `/articles/${slug}`
    const created = await createEditorialArticle(payload, {
      siteId,
      publicationId: String(publication.id),
      title: 'RC415 Journey Article',
      slug,
      canonicalPath: articlePath,
      summary: 'RC4-15 backup/restore journey sentinel.',
      actor: { id: 'rc415-author', role: 'author' },
      sourceMarkdown: `# RC415 journey\n\n${RC415_BODY_MARKER}`,
    })
    const articleId = String(created.article.id)
    const contentId = String((created.content as { id?: unknown })?.id ?? created.content ?? '')
    await requestEditorialReview(payload, {
      articleId,
      actor: { id: 'rc415-author', role: 'author' },
    })
    await decideEditorialReview(payload, {
      articleId,
      actor: { id: 'rc415-editor', role: 'editor' },
      approved: true,
    })
    const publishKey = `rc415-publish-${suffix}`
    await scheduleEditorialPublication(payload, {
      articleId,
      actor: { id: 'rc415-publisher', role: 'publisher' },
      scheduledFor: '2026-01-01T00:00:00.000Z',
      timeZone: 'UTC',
      idempotencyKey: publishKey,
    })
    const published = await publishScheduledArticle(payload, {
      articleId,
      actor: { id: 'rc415-publisher', role: 'publisher' },
      idempotencyKey: publishKey,
      now: '2026-01-01T00:01:00.000Z',
    })
    if (!published) throw new Error('Journey article did not publish.')
    const readback = await loadPublishedArticleByPath(payload, { siteId, path: articlePath })
    if (!readback.bodyText.includes(RC415_BODY_MARKER))
      throw new Error('Journey article readback does not contain the body marker.')

    // Sentinels.
    const counts: Record<string, number> = {}
    for (const collection of RC415_SENTINEL_COLLECTIONS) {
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

    await mkdir(mediaDir, { recursive: true })
    await writeFile(path.join(mediaDir, RC415_SENTINEL_FILE), RC415_SENTINEL_BYTES)

    const fixture = {
      counts,
      member: { id: String(member.id), email: String(member.email) },
      journey: {
        contentId,
        slug,
        path: articlePath,
        siteId,
        bodyMarker: RC415_BODY_MARKER,
      },
      sentinelFile: {
        name: RC415_SENTINEL_FILE,
        bytes: RC415_SENTINEL_BYTES.length,
        sha256: createHash('sha256').update(RC415_SENTINEL_BYTES).digest('hex'),
      },
    }
    await mkdir(path.dirname(fixturePath), { recursive: true })
    await writeFile(fixturePath, JSON.stringify(fixture, null, 2))
    console.log(`rc415-journey-snapshot: journey article ${slug} published; fixture written`)
  } finally {
    await payload.db.destroy?.()
  }
  process.exit(0)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
