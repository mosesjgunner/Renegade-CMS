/**
 * HARD-09 disaster-recovery proof: snapshot the seeded scratch source
 * install before backup. Records, into the fixture JSON the restore
 * verification suite later asserts against:
 *
 * - per-collection record counts for the sentinel collections,
 * - one sentinel site (id + hosts + active theme), member (id +
 *   email), published content record (id + slug + hero media id) and
 *   that hero media asset,
 * - one sentinel order, created through the Payload local API
 *   (merchant connection -> cart -> checkout session -> order) when
 *   the chain accepts it; if creation is refused the fixture records
 *   `order: null` and the full-table fidelity proof below still
 *   covers the orders table byte-for-byte,
 * - one sentinel queued job row count (`payload-jobs` in a
 *   non-terminal state),
 * - a sentinel media FILE written into MEDIA_DIR with known bytes,
 * - a full-table fidelity map: for every table in the public schema,
 *   the row count and an order-independent md5 multiset hash of every
 *   row's text form. The restore verification recomputes the same map
 *   against the restored database; equality is the byte-level proof
 *   that the dump/restore round trip lost nothing anywhere, including
 *   tables no product-level sentinel names.
 *
 * Refuses to run against any database whose name does not contain
 * "hard09" — scratch databases only.
 *
 * Env: DATABASE_URL, MEDIA_DIR, HARD09_FIXTURE (output path).
 */
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { Client } from 'pg'
import { getPayload } from 'payload'

import config from '../payload.config'

export const HARD09_SENTINEL_COLLECTIONS = [
  'sites',
  'members',
  'member-site-roles',
  'profiles',
  'spaces',
  'publications',
  'content',
  'media-assets',
  'media-usages',
  'orders',
  'payload-jobs',
] as const

export const HARD09_SENTINEL_FILE = 'hard09-sentinel.bin'
export const HARD09_SENTINEL_BYTES = Buffer.from(
  'renegade-hard09-backup-restore-sentinel\n'.repeat(64),
)

export async function tableFidelityMap(databaseUrl: string) {
  const client = new Client({ connectionString: databaseUrl })
  await client.connect()
  try {
    const tables = await client.query(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
    )
    const map: Record<string, { count: number; hash: string }> = {}
    for (const row of tables.rows as Array<{ tablename: string }>) {
      const name = row.tablename
      const result = await client.query(
        `SELECT count(*)::int AS count, md5(COALESCE(string_agg(md5(t::text), '' ORDER BY md5(t::text)), '')) AS hash FROM "${name}" t`,
      )
      map[name] = { count: Number(result.rows[0].count), hash: String(result.rows[0].hash) }
    }
    return map
  } finally {
    await client.end()
  }
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL ?? ''
  if (!databaseUrl.includes('hard09')) {
    throw new Error(
      `hard09-snapshot refuses a non-hard09 database: ${databaseUrl.replace(/:[^:@/]+@/, ':***@')}`,
    )
  }
  const mediaDir = process.env.MEDIA_DIR
  const fixturePath = process.env.HARD09_FIXTURE
  if (!mediaDir || !fixturePath)
    throw new Error('Set MEDIA_DIR and HARD09_FIXTURE for the hard09 snapshot.')

  const payload = await getPayload({ config })
  try {
    const counts: Record<string, number> = {}
    for (const collection of HARD09_SENTINEL_COLLECTIONS) {
      const result = await payload.count({
        collection: collection as never,
        overrideAccess: true,
      } as never)
      counts[collection] = (result as { totalDocs: number }).totalDocs
    }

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
    // Site identity as the product resolves it: the sites record plus
    // the site-settings global (canonical origin + active theme).
    const { resolveSiteSettings } = await import('../modules/core/site-settings')
    const settings = await resolveSiteSettings(payload as never)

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

    // Sentinel order: create the minimal commerce chain through the
    // local API (the same overrideAccess pattern the commerce
    // integration suites use). Any refusal is recorded, not fatal —
    // the fidelity map below covers the orders table regardless.
    let order: { id: string; orderNumber: string; amountMinor: string; state: string } | null = null
    try {
      const merchant = await payload.create({
        collection: 'merchant-connections' as never,
        data: {
          site: siteId,
          label: 'HARD-09 Sentinel Merchant',
          providerKey: 'deterministic-test',
          merchantCountry: 'US',
          status: 'active',
        },
        overrideAccess: true,
      } as never)
      const cart = await payload.create({
        collection: 'carts' as never,
        data: { site: siteId, currency: 'USD', items: [] },
        overrideAccess: true,
      } as never)
      const session = await payload.create({
        collection: 'checkout-sessions' as never,
        data: {
          site: siteId,
          cart: (cart as unknown as { id: string }).id,
          merchantConnection: (merchant as unknown as { id: string }).id,
          currency: 'USD',
          amountMinor: '4200',
        },
        overrideAccess: true,
      } as never)
      const created = await payload.create({
        collection: 'orders' as never,
        data: {
          site: siteId,
          checkoutSession: (session as unknown as { id: string }).id,
          merchantConnection: (merchant as unknown as { id: string }).id,
          orderNumber: 'HARD09-SENTINEL-ORDER',
          state: 'paid',
          currency: 'USD',
          amountMinor: '4200',
          items: [{ title: 'HARD-09 sentinel item', quantity: 1, amountMinor: '4200' }],
        },
        overrideAccess: true,
      } as never)
      const doc = created as unknown as Record<string, unknown>
      order = {
        id: String(doc.id),
        orderNumber: String(doc.orderNumber),
        amountMinor: String(doc.amountMinor),
        state: String(doc.state),
      }
      counts['orders'] = counts['orders'] + 1
    } catch (error) {
      console.log(
        `hard09-snapshot: sentinel order chain refused (${error instanceof Error ? error.message : String(error)}); fidelity map still covers orders`,
      )
    }

    // Sentinel queued job: queue real work (the operations-backup
    // task) and leave it unprocessed — no worker runs in this proof —
    // so the restore verification can prove queued work survives.
    try {
      await (
        payload as unknown as {
          jobs: { queue: (input: unknown) => Promise<unknown> }
        }
      ).jobs.queue({ task: 'operations-backup', input: {} })
    } catch (error) {
      console.log(
        `hard09-snapshot: sentinel job queue refused (${error instanceof Error ? error.message : String(error)})`,
      )
    }
    const queuedJobs = await payload.count({
      collection: 'payload-jobs' as never,
      overrideAccess: true,
      where: { completedAt: { exists: false } },
    } as never)
    counts['payload-jobs'] = (queuedJobs as { totalDocs: number }).totalDocs

    await mkdir(mediaDir, { recursive: true })
    await writeFile(path.join(mediaDir, HARD09_SENTINEL_FILE), HARD09_SENTINEL_BYTES)

    // The seed deliberately keeps its demo content out of discovery
    // (removeFromDiscovery). A launched site's content is discoverable,
    // so the fixture flips that one operator flag on the sentinel
    // content and rebuilds the search projection on the source: the
    // backup then carries a real search index, and the restore suite
    // can prove it answers and rebuilds identically after restore.
    let searchRows = 0
    try {
      await payload.update({
        collection: 'content' as never,
        id: String(content.id),
        data: { removeFromDiscovery: false } as never,
        overrideAccess: true,
      } as never)
      const { rebuildSearchProjection } = await import('../modules/public/search-projection')
      await rebuildSearchProjection(payload as never, siteId)
      const probe = new Client({ connectionString: databaseUrl })
      await probe.connect()
      try {
        const result = await probe.query(
          'SELECT count(*)::int AS count FROM search_documents WHERE canonical_id = $1',
          [String(content.id)],
        )
        searchRows = Number(result.rows[0].count)
      } finally {
        await probe.end()
      }
    } catch (error) {
      console.log(
        `hard09-snapshot: search fixture preparation refused (${error instanceof Error ? error.message : String(error)})`,
      )
    }

    const tables = await tableFidelityMap(databaseUrl)

    const fixture = {
      counts,
      site: {
        id: siteId,
        slug: String(site.slug ?? ''),
        canonicalOrigin: String(settings.canonicalOrigin ?? ''),
        themeId: String(settings.themeId ?? ''),
      },
      member: { id: String(member.id), email: String(member.email) },
      content: { id: String(content.id), slug: String(content.slug), heroMediaId },
      media: {
        id: heroMediaId,
        storageLocation: String(
          (media as unknown as Record<string, unknown>).storageLocation ?? '',
        ),
      },
      order,
      queuedJobs: (queuedJobs as { totalDocs: number }).totalDocs,
      searchRows,
      sentinelFile: {
        name: HARD09_SENTINEL_FILE,
        sha256: createHash('sha256').update(HARD09_SENTINEL_BYTES).digest('hex'),
        bytes: HARD09_SENTINEL_BYTES.length,
      },
      tables,
    }
    await mkdir(path.dirname(fixturePath), { recursive: true })
    await writeFile(fixturePath, `${JSON.stringify(fixture, null, 2)}\n`)
    console.log(`hard09-snapshot: fixture written to ${fixturePath}`)
  } finally {
    await payload.db.destroy?.()
  }
  process.exit(0)
}

if (process.argv[1]?.endsWith('hard09-snapshot.ts'))
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
