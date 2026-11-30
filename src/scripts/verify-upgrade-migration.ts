import { Client } from 'pg'
import { getPayload, type Payload } from 'payload'

import { migrations } from '../migrations'
import * as eventsEntitlementMigration from '../migrations/20260923_090000_events_required_entitlement'
import { assertPublishingRuntimeSchema } from './assert-publishing-runtime-schema'
import { assertUuidRuntimeSchema } from './assert-uuid-runtime-schema'

/** Advance this name, and only this name, when the supported upgrade baseline moves. */
export const UPGRADE_BASELINE = '20260914_110000_med_05_video_workflow'

/**
 * RC4-02 rehearsal states: shipped states an operator may upgrade FROM,
 * each frozen at its last migration. Derived from the git record on
 * 2026-11-29 (`git ls-tree <ref> src/migrations`): the rc3 tag
 * (1d6930a) and the RC4-01 merge (main 9738a95, PR #160) both carry
 * exactly the same 180 migrations as the current tree, ending at
 * 20261126_120000_rc3_ce_monetization — neither RC3's freeze nor
 * RC4-01 added a migration. These legs therefore prove state carry:
 * data written at those states survives a full current migration pass
 * with zero loss, and the pass completes cleanly and idempotently
 * from a database already at the state's boundary. When a future pass
 * adds migrations, the same legs become real partial-to-full upgrades
 * automatically. Do NOT advance a frozen name silently — moving a
 * state's boundary is a deliberate decision, like UPGRADE_BASELINE.
 */
export const UPGRADE_REHEARSAL_STATES = [
  { name: 'rc3', lastMigration: '20261126_120000_rc3_ce_monetization' },
  { name: 'rc4-01', lastMigration: '20261126_120000_rc3_ce_monetization' },
] as const
const baselineIndex = migrations.findIndex(({ name }) => name === UPGRADE_BASELINE)
const eventsEntitlementMigrationIndex = migrations.findIndex(
  ({ name }) => name === '20260923_090000_events_required_entitlement',
)
const ids = {
  site: '10000000-0000-4000-8000-000000000001',
  member: '10000000-0000-4000-8000-000000000002',
  identity: '10000000-0000-4000-8000-000000000003',
  profile: '10000000-0000-4000-8000-000000000004',
  space: '10000000-0000-4000-8000-000000000005',
  publication: '10000000-0000-4000-8000-000000000006',
  media: '10000000-0000-4000-8000-000000000007',
  content: '10000000-0000-4000-8000-000000000008',
  account: '10000000-0000-4000-8000-000000000009',
  draft: '10000000-0000-4000-8000-000000000010',
  variant: '10000000-0000-4000-8000-000000000011',
  queue: '10000000-0000-4000-8000-000000000012',
}
const timestamp = '2026-08-25T12:34:56.789Z'
type Pool = {
  query: (sql: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>
}
const poolFor = (payload: Payload) => (payload.db as Payload['db'] & { pool: Pool }).pool
const migrationDb = (payload: Payload) =>
  payload.db as Payload['db'] & {
    migrate: (args: { migrations: typeof migrations }) => Promise<void>
  }

function scratchUrl() {
  const url = process.env.UPGRADE_MIGRATION_DATABASE_URL
  if (!url)
    throw new Error(
      'Set UPGRADE_MIGRATION_DATABASE_URL to a dedicated database ending in _upgrade_acceptance.',
    )
  if (!new URL(url).pathname.replace(/^\//, '').endsWith('_upgrade_acceptance'))
    throw new Error('Refusing to reset a database not named *_upgrade_acceptance.')
  return url
}

async function createHistoricalFixture(payload: Payload) {
  const create = (collection: string, data: Record<string, unknown>) =>
    payload.create({
      collection: collection as never,
      data: data as never,
      depth: 0,
      overrideAccess: true,
      context: { skipTenantBoundary: true },
    })
  const sentinel = async (
    key: keyof typeof ids,
    collection: string,
    data: Record<string, unknown>,
  ) => {
    const record = await create(collection, data)
    ids[key] = String((record as { id: string }).id)
  }
  // Payload's current collection schema includes columns added after UPGRADE_BASELINE
  // (e.g. media_assets.original_blob_id). payload.create() would insert those columns
  // even when unset, which fails against the historical schema. Insert baseline-only
  // columns directly instead.
  const insertRow = async (table: string, columns: string[], values: unknown[]) => {
    const placeholders = columns.map((_, index) => `$${index + 1}`).join(', ')
    await poolFor(payload).query(
      `INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(', ')})
       VALUES (${placeholders})`,
      values,
    )
  }
  // The upgrade baseline predates community_registration_policy, which exists
  // in today's Sites collection. Insert only columns present at the baseline.
  await insertRow(
    'sites',
    ['id', 'name', 'slug', 'lifecycle', 'created_at', 'updated_at'],
    [ids.site, 'Upgrade Sentinel Site', 'upgrade-sentinel', 'active', timestamp, timestamp],
  )
  await insertRow(
    'members',
    ['id', 'display_name', 'email', 'status', 'created_at', 'updated_at'],
    [
      ids.member,
      'Upgrade Sentinel Member',
      'upgrade-sentinel@example.test',
      'active',
      timestamp,
      timestamp,
    ],
  )
  await sentinel('identity', 'linked-identities', {
    id: ids.identity,
    member: ids.member,
    kind: 'email-magic-link',
    providerKey: 'email',
    externalSubject: 'upgrade-sentinel@example.test',
    verifiedAt: timestamp,
  })
  await insertRow(
    'profiles',
    ['id', 'member_id', 'display_name', 'handle', 'visibility', 'created_at', 'updated_at'],
    [
      ids.profile,
      ids.member,
      'Upgrade Sentinel Member',
      'upgrade-sentinel',
      'public',
      timestamp,
      timestamp,
    ],
  )
  await poolFor(payload).query(
    `INSERT INTO spaces (id, site_id, member_id, profile_id, handle, canonical_path, display_name, visibility, moderation_state, transfer_state, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)`,
    [
      ids.space,
      ids.site,
      ids.member,
      ids.profile,
      'upgrade-sentinel',
      '/members/upgrade-sentinel',
      'Upgrade Sentinel Space',
      'public',
      'clear',
      'none',
      timestamp,
    ],
  )
  await sentinel('publication', 'publications', {
    id: ids.publication,
    site: ids.site,
    owner: ids.member,
    space: ids.space,
    name: 'Upgrade Sentinel Publication',
    slug: 'upgrade-sentinel',
    canonicalBasePath: '/blogs/upgrade-sentinel',
    status: 'active',
    visibility: 'public',
  })
  await insertRow(
    'media_assets',
    [
      'id',
      'site_id',
      'publication_id',
      'space_id',
      'owner_id',
      'title',
      'kind',
      'storage_location',
      'storage_provider',
      'mime_type',
      'alt_text',
      'created_at',
      'updated_at',
    ],
    [
      ids.media,
      ids.site,
      ids.publication,
      ids.space,
      ids.member,
      'Upgrade sentinel image',
      'image',
      'local://upgrade-sentinel/image.jpg',
      'local',
      'image/jpeg',
      'A migration sentinel image',
      timestamp,
      timestamp,
    ],
  )
  await poolFor(payload).query(
    `INSERT INTO content (id, site_id, publication_id, space_id, owner_id, content_type, title, slug, canonical_path, summary, status, published_at, hero_media_id, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14)`,
    [
      ids.content,
      ids.site,
      ids.publication,
      ids.space,
      ids.member,
      'article',
      'Upgrade Sentinel Article',
      'upgrade-sentinel-article',
      '/blogs/upgrade-sentinel/upgrade-sentinel-article',
      'Pre-Second-Pass editorial content.',
      'published',
      timestamp,
      ids.media,
      timestamp,
    ],
  )
  await sentinel('account', 'social-accounts', {
    id: ids.account,
    site: ids.site,
    publication: ids.publication,
    space: ids.space,
    owner: ids.member,
    displayName: 'Upgrade Sentinel Bluesky',
    network: 'bluesky',
    actorType: 'publication',
    externalAccountId: 'upgrade-sentinel',
    capabilities: {},
  })
  await sentinel('draft', 'social-drafts', {
    id: ids.draft,
    site: ids.site,
    publication: ids.publication,
    space: ids.space,
    owner: ids.member,
    title: 'Upgrade sentinel social draft',
    sourceContent: ids.content,
    status: 'scheduled',
    requiresReview: true,
    canonicalUrl: 'https://example.test/upgrade-sentinel-article',
  })
  // The historical variant schema predates the YouTube upload field.
  await insertRow(
    'social_network_variants',
    ['id', 'draft_id', 'account_id', 'label', 'network', 'text', 'status', 'idempotency_key'],
    [
      ids.variant,
      ids.draft,
      ids.account,
      'Bluesky',
      'bluesky',
      'Upgrade sentinel social content',
      'scheduled',
      'upgrade-sentinel-variant',
    ],
  )
  await insertRow(
    'social_network_variants_rels',
    ['order', 'parent_id', 'path', 'media_assets_id'],
    [1, ids.variant, 'attachments', ids.media],
  )
  // RC3-16 added recurrence/handoff columns to social_queue_items after
  // the upgrade baseline; insert baseline-only columns directly, like
  // the media and content sentinels above.
  await insertRow(
    'social_queue_items',
    [
      'id',
      'variant_id',
      'account_id',
      'scheduled_for',
      'time_zone',
      'status',
      'idempotency_key',
      'attempt_count',
      'created_at',
      'updated_at',
    ],
    [
      ids.queue,
      ids.variant,
      ids.account,
      timestamp,
      'UTC',
      'scheduled',
      'upgrade-sentinel-queue',
      0,
      timestamp,
      timestamp,
    ],
  )
  for (const table of [
    'sites',
    'members',
    'linked_identities',
    'profiles',
    'spaces',
    'publications',
    'media_assets',
    'content',
    'social_accounts',
    'social_drafts',
    'social_network_variants',
    'social_queue_items',
  ])
    await poolFor(payload).query(
      `UPDATE ${table} SET created_at = $1, updated_at = $1 WHERE id = ANY($2::uuid[])`,
      [timestamp, Object.values(ids)],
    )
}

async function assertUpgrade(payload: Payload) {
  const one = async (sql: string, values: unknown[] = []) =>
    (await poolFor(payload).query(sql, values)).rows[0]
  const content = await one(
    'SELECT id, slug, canonical_path, created_at, hero_media_id FROM content WHERE id = $1',
    [ids.content],
  )
  if (
    !content ||
    content.id !== ids.content ||
    content.slug !== 'upgrade-sentinel-article' ||
    content.canonical_path !== '/blogs/upgrade-sentinel/upgrade-sentinel-article' ||
    content.hero_media_id !== ids.media ||
    new Date(content.created_at as Date).toISOString() !== timestamp
  )
    throw new Error(
      'Upgrade altered content identity, canonical data, timestamp, or media relationship.',
    )
  if (
    (await one('SELECT source_content_id FROM social_drafts WHERE id = $1', [ids.draft]))
      ?.source_content_id !== ids.content
  )
    throw new Error('Upgrade broke the social relationship.')
  const variant = await one(
    `SELECT v.draft_id, v.account_id, r.media_assets_id
     FROM social_network_variants v
     JOIN social_network_variants_rels r ON r.parent_id = v.id AND r.path = 'attachments'
     WHERE v.id = $1`,
    [ids.variant],
  )
  if (
    variant?.draft_id !== ids.draft ||
    variant?.account_id !== ids.account ||
    variant?.media_assets_id !== ids.media
  )
    throw new Error('Upgrade broke the social variant attachment relationship.')
  const duplicate = await one(
    'SELECT (SELECT count(*) FROM content WHERE id = $1) AS content_count, (SELECT count(*) FROM social_queue_items WHERE id = $2) AS queue_count',
    [ids.content, ids.queue],
  )
  if (Number(duplicate?.content_count) !== 1 || Number(duplicate?.queue_count) !== 1)
    throw new Error('Upgrade duplicated sentinel records.')
  if (
    (await one('SELECT rights_status FROM media_assets WHERE id = $1', [ids.media]))
      ?.rights_status !== 'approved'
  )
    throw new Error('Existing media did not receive the safe rights default.')
  const enumRows = await poolFor(payload).query(
    "SELECT enumlabel FROM pg_enum JOIN pg_type ON pg_enum.enumtypid = pg_type.oid WHERE typname = 'enum_payload_jobs_task_slug'",
  )
  for (const task of [
    'editorial-publish',
    'content-release-execute',
    'media-import',
    'social-publish',
    'audience-email-delivery',
    'commerce-abandon-checkouts',
  ])
    if (!enumRows.rows.some((row) => row.enumlabel === task))
      throw new Error(`Payload Jobs task enum missing ${task}.`)
  const purposeRows = await poolFor(payload).query(
    "SELECT enumlabel FROM pg_enum JOIN pg_type ON pg_enum.enumtypid = pg_type.oid WHERE typname = 'enum_media_usages_purpose'",
  )
  if (!purposeRows.rows.some((row) => row.enumlabel === 'newsletter'))
    throw new Error('Shared media enum missing newsletter.')
  const eventsEntitlement = await poolFor(payload).query(
    `SELECT data_type, is_nullable, column_default FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'events'
       AND column_name = 'required_entitlement'`,
  )
  if (
    eventsEntitlement.rows.length !== 1 ||
    eventsEntitlement.rows[0]?.data_type !== 'jsonb' ||
    eventsEntitlement.rows[0]?.is_nullable !== 'YES' ||
    eventsEntitlement.rows[0]?.column_default !== null
  )
    throw new Error('Upgrade did not create the optional Events entitlement JSON column.')
  await assertPublishingRuntimeSchema(poolFor(payload))
  await assertUuidRuntimeSchema(poolFor(payload))
  const form = await payload.create({
    collection: 'form-definitions',
    data: {
      site: ids.site,
      name: 'Upgrade-ready form',
      publicPath: '/upgrade-ready-form',
      settings: {},
    },
    overrideAccess: true,
  } as never)
  if (
    !form.id ||
    (
      await payload.findByID({
        collection: 'content',
        id: ids.content,
        depth: 1,
        overrideAccess: true,
      })
    ).id !== ids.content
  )
    throw new Error('Payload boot/read/write failed after upgrade.')
}

export async function verifyUpgradeMigration() {
  if (baselineIndex < 0) throw new Error(`Missing upgrade baseline ${UPGRADE_BASELINE}.`)
  if (eventsEntitlementMigrationIndex <= baselineIndex)
    throw new Error('Missing Events entitlement repair migration after the upgrade baseline.')
  const url = scratchUrl(),
    client = new Client({ connectionString: url })
  await client.connect()
  try {
    await client.query(
      'DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; GRANT ALL ON SCHEMA public TO public;',
    )
  } finally {
    await client.end()
  }
  const previousDatabaseUrl = process.env.DATABASE_URL
  process.env.DATABASE_URL = url
  process.env.RENEGADE_MODULES = process.env.RENEGADE_MODULES || 'all'
  process.env.RENEGADE_ALLOW_UNSAFE_COLLECTION_COUNT = 'true'
  try {
    const { default: config } = await import('../payload.config')
    const payload = await getPayload({ config })
    try {
      await migrationDb(payload).migrate({ migrations: migrations.slice(0, baselineIndex + 1) })
      await createHistoricalFixture(payload)
      // Reproduce the release-gate database: every pre-fix migration is marked
      // applied, while the Events JSON column is still absent.
      await migrationDb(payload).migrate({
        migrations: migrations.slice(0, eventsEntitlementMigrationIndex),
      })
      const preFixMigrations = await poolFor(payload).query(
        'SELECT count(*) FROM payload_migrations',
      )
      const preFixColumn = await poolFor(payload).query(
        `SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'events'
           AND column_name = 'required_entitlement'`,
      )
      if (
        Number(preFixMigrations.rows[0]?.count) !== eventsEntitlementMigrationIndex ||
        preFixColumn.rows.length !== 0
      )
        throw new Error('Could not reproduce the pre-fix Events schema before upgrading.')
      await migrationDb(payload).migrate({ migrations })
      await assertUpgrade(payload)
      const migrationArgs = {
        db: (payload.db as Payload['db'] & { drizzle: unknown }).drizzle,
        payload,
        req: {},
      } as Parameters<typeof eventsEntitlementMigration.down>[0]
      await eventsEntitlementMigration.down(migrationArgs)
      const afterDown = await poolFor(payload).query(
        `SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'events'
           AND column_name = 'required_entitlement'`,
      )
      if (afterDown.rows.length !== 0)
        throw new Error('Events entitlement rollback did not remove its column.')
      await eventsEntitlementMigration.up(migrationArgs)
      await eventsEntitlementMigration.up(migrationArgs)
      const afterRestore = await poolFor(payload).query(
        `SELECT data_type, is_nullable, column_default FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'events'
           AND column_name = 'required_entitlement'`,
      )
      const preservedContent = await poolFor(payload).query(
        'SELECT id FROM content WHERE id = $1',
        [ids.content],
      )
      if (
        afterRestore.rows.length !== 1 ||
        afterRestore.rows[0]?.data_type !== 'jsonb' ||
        afterRestore.rows[0]?.is_nullable !== 'YES' ||
        afterRestore.rows[0]?.column_default !== null ||
        preservedContent.rows[0]?.id !== ids.content
      )
        throw new Error(
          'Events entitlement rollback and replay did not preserve the schema or data.',
        )
      await migrationDb(payload).migrate({ migrations })
      const applied = await poolFor(payload).query('SELECT count(*) FROM payload_migrations')
      if (Number(applied.rows[0]?.count) !== migrations.length)
        throw new Error('Repeat migration invocation changed migration state.')
    } finally {
      await payload.db.destroy?.()
    }
  } finally {
    process.env.DATABASE_URL = previousDatabaseUrl
  }
}

type StateFixtureIds = {
  site: string
  member: string
  publication: string
  media: string
  content: string
  /** The canonical path as actually stored at the state (the write
   * path derives it from the content type); the upgrade must carry
   * the stored value unchanged. */
  contentCanonicalPath: string
}

/**
 * Sentinel fixture written at a rehearsal state's own schema through
 * the product's write path (unlike the historical fixture, which must
 * insert baseline-era columns by hand). Payload generates the ids, so
 * the created records' ids are captured and threaded through — the
 * same pattern the historical fixture's sentinel() uses. The content
 * create also passes through RC4-01's tenant-boundary hook:
 * publication and content share one site, so the write is legitimate
 * and must succeed.
 */
async function createStateFixture(payload: Payload): Promise<StateFixtureIds> {
  const create = async (collection: string, data: Record<string, unknown>) =>
    String(
      (
        (await payload.create({
          collection: collection as never,
          data: data as never,
          depth: 0,
          overrideAccess: true,
          context: { skipTenantBoundary: true },
        })) as { id: string }
      ).id,
    )
  const site = await create('sites', {
    name: 'Rehearsal State Site',
    slug: 'rehearsal-state',
    lifecycle: 'active',
  })
  const member = await create('members', {
    displayName: 'Rehearsal State Member',
    email: 'rehearsal-state@example.test',
    status: 'active',
  })
  // The publication slug must differ from the site slug: the sites
  // afterChange hook (src/collections/Sites.ts) auto-provisions a
  // default publication carrying the site's own slug, so reusing it
  // here would collide on the (site, slug) unique index — the exact
  // A04-class failure this pass exists to surface as a named error
  // rather than discover by accident.
  const publication = await create('publications', {
    site,
    owner: member,
    name: 'Rehearsal State Publication',
    slug: 'rehearsal-state-publication',
    canonicalBasePath: '/blogs/rehearsal-state-publication',
    status: 'active',
    visibility: 'public',
  })
  const media = await create('media-assets', {
    site,
    publication,
    owner: member,
    title: 'Rehearsal state image',
    kind: 'image',
    storageLocation: 'local://rehearsal-state/image.jpg',
    storageProvider: 'local',
    mimeType: 'image/jpeg',
    altText: 'A rehearsal state sentinel image',
  })
  const content = await create('content', {
    site,
    publication,
    owner: member,
    contentType: 'article',
    title: 'Rehearsal State Article',
    slug: 'rehearsal-state-article',
    canonicalPath: '/blogs/rehearsal-state/rehearsal-state-article',
    summary: 'Content written at a shipped state, carried across an upgrade.',
    // The hierarchy guard requires an editor body before an article
    // may be published — a minimal Lexical paragraph, the same shape
    // the integration fixtures use.
    body: {
      root: {
        type: 'root',
        version: 1,
        children: [
          {
            type: 'paragraph',
            version: 1,
            children: [{ type: 'text', version: 1, text: 'Rehearsal state sentinel body.' }],
          },
        ],
      },
    },
    status: 'published',
    publishedAt: timestamp,
    heroMedia: media,
  })
  const stored = await poolFor(payload).query('SELECT canonical_path FROM content WHERE id = $1', [
    content,
  ])
  const contentCanonicalPath = stored.rows[0]?.canonical_path
  if (typeof contentCanonicalPath !== 'string' || !contentCanonicalPath)
    throw new Error('State fixture content has no stored canonical path to carry.')
  return { site, member, publication, media, content, contentCanonicalPath }
}

async function assertStateCarried(payload: Payload, stateIds: StateFixtureIds) {
  const one = async (sql: string, values: unknown[] = []) =>
    (await poolFor(payload).query(sql, values)).rows[0]
  const content = await one(
    'SELECT id, slug, canonical_path, hero_media_id FROM content WHERE id = $1',
    [stateIds.content],
  )
  if (
    !content ||
    content.slug !== 'rehearsal-state-article' ||
    content.canonical_path !== stateIds.contentCanonicalPath ||
    content.hero_media_id !== stateIds.media
  )
    throw new Error('Upgrade from a rehearsal state altered or lost sentinel content.')
  for (const [table, id] of [
    ['sites', stateIds.site],
    ['members', stateIds.member],
    ['publications', stateIds.publication],
    ['media_assets', stateIds.media],
  ] as const) {
    const row = await one(`SELECT count(*) AS count FROM ${table} WHERE id = $1`, [id])
    if (Number(row?.count) !== 1)
      throw new Error(`Upgrade from a rehearsal state lost or duplicated a ${table} sentinel.`)
  }
  const member = await payload.findByID({
    collection: 'members',
    id: stateIds.member,
    depth: 0,
    overrideAccess: true,
  })
  if (!member || (member as { email?: string }).email !== 'rehearsal-state@example.test')
    throw new Error('Payload readback of a rehearsal state member failed after upgrade.')
  await assertPublishingRuntimeSchema(poolFor(payload))
  await assertUuidRuntimeSchema(poolFor(payload))
}

/**
 * One frozen rehearsal state, run as two child processes (the script's
 * default run spawns both per state):
 *
 * - `--phase migrate`: reset the scratch database and migrate it to
 *   the state's boundary, then exit.
 * - `--phase verify`: boot against the state database, write the state
 *   fixture through the product's write path, migrate to current, and
 *   prove zero data loss plus a clean, idempotent migration
 *   completion.
 *
 * The phase split mirrors how upgrades actually happen (migration is
 * a dedicated step — `upgrade:operational` / `payload migrate` — and
 * the application then boots against the migrated database) and the
 * pod19 scratch pattern of one process per phase.
 */
export async function verifyUpgradeRehearsalState(stateName: string, phase: string) {
  const state = UPGRADE_REHEARSAL_STATES.find((candidate) => candidate.name === stateName)
  if (!state) throw new Error(`Unknown rehearsal state ${stateName}.`)
  const boundaryIndex = migrations.findIndex(({ name }) => name === state.lastMigration)
  if (boundaryIndex < 0)
    throw new Error(`Missing rehearsal state boundary ${state.lastMigration} (${state.name}).`)
  const url = scratchUrl()
  if (phase === 'migrate') {
    const client = new Client({ connectionString: url })
    await client.connect()
    try {
      await client.query(
        'DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; GRANT ALL ON SCHEMA public TO public;',
      )
    } finally {
      await client.end()
    }
  }
  const previousDatabaseUrl = process.env.DATABASE_URL
  process.env.DATABASE_URL = url
  process.env.RENEGADE_MODULES = process.env.RENEGADE_MODULES || 'all'
  process.env.RENEGADE_ALLOW_UNSAFE_COLLECTION_COUNT = 'true'
  try {
    const { default: config } = await import('../payload.config')
    const payload = await getPayload({ config })
    try {
      if (phase === 'migrate') {
        await migrationDb(payload).migrate({ migrations: migrations.slice(0, boundaryIndex + 1) })
        const atBoundary = await poolFor(payload).query('SELECT count(*) FROM payload_migrations')
        if (Number(atBoundary.rows[0]?.count) !== boundaryIndex + 1)
          throw new Error(`Could not reproduce the ${state.name} migration state.`)
        console.log(
          `Upgrade rehearsal state prepared: ${state.name} at ${state.lastMigration} (${boundaryIndex + 1} migrations).`,
        )
      } else if (phase === 'verify') {
        const fixtureIds = await createStateFixture(payload)
        await migrationDb(payload).migrate({ migrations })
        await assertStateCarried(payload, fixtureIds)
        await migrationDb(payload).migrate({ migrations })
        const applied = await poolFor(payload).query('SELECT count(*) FROM payload_migrations')
        if (Number(applied.rows[0]?.count) !== migrations.length)
          throw new Error(`Repeat migration invocation changed migration state (${state.name}).`)
        console.log(
          `Upgrade rehearsal state passed: ${state.name} (${state.lastMigration}) -> current, zero data loss.`,
        )
      } else throw new Error(`Unknown rehearsal phase ${phase}.`)
    } finally {
      await payload.db.destroy?.()
    }
  } finally {
    process.env.DATABASE_URL = previousDatabaseUrl
  }
}

if (process.argv[1]?.endsWith('verify-upgrade-migration.ts')) {
  const stateArgIndex = process.argv.indexOf('--state')
  if (stateArgIndex >= 0) {
    const phaseArgIndex = process.argv.indexOf('--phase')
    verifyUpgradeRehearsalState(
      process.argv[stateArgIndex + 1] ?? '',
      process.argv[phaseArgIndex + 1] ?? '',
    )
      .then(() => process.exit(0))
      .catch((error) => {
        console.error(error)
        process.exit(1)
      })
  } else
    verifyUpgradeMigration()
      .then(async () => {
        console.log(`Upgrade rehearsal passed: ${UPGRADE_BASELINE} -> current.`)
        // Two child processes per rehearsal state (migrate, then
        // verify) — see the note on verifyUpgradeRehearsalState.
        const { spawnSync } = await import('node:child_process')
        const path = await import('node:path')
        const { fileURLToPath } = await import('node:url')
        const scriptPath = fileURLToPath(import.meta.url)
        const tsxBin = path.resolve(path.dirname(scriptPath), '../../node_modules/.bin/tsx')
        for (const state of UPGRADE_REHEARSAL_STATES) {
          for (const phase of ['migrate', 'verify'] as const) {
            const child = spawnSync(tsxBin, [scriptPath, '--state', state.name, '--phase', phase], {
              stdio: 'inherit',
              env: process.env,
            })
            if (child.status !== 0)
              throw new Error(
                `Upgrade rehearsal state ${state.name} (${phase}) failed (${child.status}).`,
              )
          }
        }
        process.exit(0)
      })
      .catch((error) => {
        console.error(error)
        process.exit(1)
      })
}
