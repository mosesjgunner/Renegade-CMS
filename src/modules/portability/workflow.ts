import type {
  ImportAdapterKey,
  ImportCheckpoint,
  PortableManifest,
  PortableRecord,
} from './contracts'
import {
  checksum,
  deterministicImportId,
  GENERIC_IMPORT_ADAPTER_KEY,
  validatePortableManifest,
} from './contracts'
import { preflightPortableManifest, type PortablePreflightReport } from './preflight'
export { preflightPortableManifest } from './preflight'
export type {
  PortableCollisionFinding,
  PortablePreflightReport,
  CollisionClass,
  CollisionOption,
} from './preflight'

/**
 * Collections that describe a site and can safely cross an installation
 * boundary. CE05-01: `contacts`, `form-definitions`, `form-schemas` and
 * `form-submissions` are portable under the owner's Dec 12, 2026 ruling —
 * personal data travels by default and is left behind only by the owner's
 * explicit export opt-out (see site-export.ts); the collections
 * themselves are part of the format either way.
 */
export const PORTABLE_COLLECTIONS = [
  'sites',
  'brands',
  'members',
  'profiles',
  'spaces',
  'authors',
  'publications',
  'relationships',
  'page-layouts',
  'sections',
  'categories',
  'tags',
  'taxonomy-redirects',
  'public-redirects',
  'content',
  'article-family-content',
  'revision-records',
  'events',
  'timelines',
  'timeline-memberships',
  'sources',
  'albums',
  'media-assets',
  'media-usages',
  'forum-sections',
  'forums',
  'discussions',
  'discussion-posts',
  'calendar-entries',
  'products',
  'product-variants',
  'product-categories',
  'inventory-items',
  'creator-projects',
  'site-settings',
  // CE05-01 (owner ruling, Dec 12, 2026): a site's forms and the
  // people who wrote in through them are part of the site. Contacts
  // come first (submissions point at them), then form definitions,
  // their schemas, and submissions last (they point at all three).
  'contacts',
  'form-definitions',
  'form-schemas',
  'form-submissions',
] as const
export type PortableCollection = (typeof PORTABLE_COLLECTIONS)[number]
export const isPortableCollection = (value: string): value is PortableCollection =>
  (PORTABLE_COLLECTIONS as readonly string[]).includes(value)

export type FailedRow = { sourceId: string; collection: string; message: string }
export type PortabilityCheckpoint = ImportCheckpoint & {
  failedRows: readonly FailedRow[]
  completedAt?: string
}
export type ImportExecutionReport = {
  adapter: ImportAdapterKey
  dryRun: boolean
  created: number
  updated: number
  skipped: number
  mediaReconciled: number
  redirects: number
  relationshipRepairs: number
  checkpoint: PortabilityCheckpoint
  failedRows: readonly FailedRow[]
  validationErrors: readonly string[]
  /** RC4-02 (A04): read-only collision preflight run before any write. */
  preflight: PortablePreflightReport
  /**
   * HARD-06 F6-7: the full source-id -> written-id map for every
   * record this run wrote (or had already written in a resumed run).
   * Payload assigns its own ids on create, so the written id commonly
   * differs from the source id; the remap is reported explicitly here
   * instead of being discoverable only by re-reading the target.
   */
  idMap: Readonly<Record<string, string>>
  /** HARD-06 F6-7: per-record source checksum (`collection/id` ->
   * `sha256:...` of the manifest record's data), for every record in
   * the manifest, written or not. */
  sourceChecksums: Readonly<Record<string, string>>
  /**
   * CE05-01: per-collection outcome counts — created / updated /
   * skipped / failed for every collection the manifest carried. The
   * import report states exact counts (form definitions restored,
   * submissions restored, contacts restored) instead of implying a
   * completeness it did not deliver.
   */
  collectionCounts: Readonly<
    Record<string, { created: number; updated: number; skipped: number; failed: number }>
  >
}
/** Small persistence boundary, usable by Payload and integration-test fakes. */
export interface PortableStore {
  read(collection: string, id: string): Promise<Record<string, unknown> | null>
  write(
    collection: string,
    id: string,
    data: Record<string, unknown>,
  ): Promise<'created' | 'updated'>
  reconcileMedia?(record: PortableRecord): Promise<void>
  repairRelationships?(records: readonly PortableRecord[]): Promise<number>
  /**
   * Optional read-only probe for collision preflight: every existing
   * record of a collection on the target, as `{ id, data }`. Stores
   * without it still get identity classification via `read`; unique-key
   * (slug/email/derived-key) classification requires this probe.
   */
  list?(collection: string): Promise<readonly { id: string; data: Record<string, unknown> }[]>
  /**
   * Optional (HARD-06 F6-7): the id a source record was actually
   * written under, for stores whose adapter assigns its own ids (the
   * Payload CLI store). Stores that honour source ids omit it and the
   * report maps each source id to itself.
   */
  writtenId?(collection: string, id: string): string | undefined
}
const redirectRecord = (record: PortableRecord) =>
  record.collection === 'taxonomy-redirects' ||
  (typeof record.data.legacyUrl === 'string' && typeof record.data.canonicalPath === 'string')

export type PortableCollisionPolicy = 'abort' | 'skip'

export async function importPortableManifest(
  manifest: PortableManifest,
  store: PortableStore,
  options: {
    dryRun?: boolean
    checkpoint?: PortabilityCheckpoint
    runId: string
    /**
     * HARD-06 F6-6: how root collisions (any preflight class except
     * `identity-identical`, which is a no-op skip) are resolved on the
     * apply path. `abort` (the default) stops the whole run before
     * any write when any root collision exists; `skip` writes the
     * non-colliding records and reports the colliders and their
     * dependents as blocked. There is deliberately no `overwrite`
     * policy: portable import is non-destructive (owner ruling).
     */
    onCollision?: PortableCollisionPolicy
    /**
     * HARD-06 F6-6: the `targetFingerprint` of a preflight report the
     * operator decided from. When supplied, execution recomputes the
     * fingerprint from its own fresh preflight and refuses before any
     * write when it differs — a stale plan never executes against
     * changed target state.
     */
    expectPreflight?: string
  },
): Promise<ImportExecutionReport> {
  validatePortableManifest(manifest)
  // RC4-02 (A04): preflight is read-only detection + reporting and
  // runs before any write. HARD-06 F6-6: on the apply path its
  // findings now also DRIVE the collision policy (see `onCollision`
  // above) — before this fix a colliding record was still written
  // (overwriting the target row) and only its failure surfacing was
  // named. A preflight failure must not change import behaviour, so
  // it degrades to an empty report (no collisions detected, no
  // fingerprint), exactly as before.
  const emptyPreflight: PortablePreflightReport = {
    findings: [],
    blockedBy: {},
    collisions: {},
    targetFingerprint: '',
  }
  let preflight: PortablePreflightReport = emptyPreflight
  try {
    preflight = await preflightPortableManifest(manifest, store)
  } catch {
    preflight = emptyPreflight
  }
  const dryRun = options.dryRun ?? true,
    sourceChecksum = checksum(manifest.records),
    prior = options.checkpoint
  if (
    options.expectPreflight !== undefined &&
    preflight.targetFingerprint !== options.expectPreflight
  )
    throw new Error('Preflight is stale: target state changed since the report was produced.')
  if (prior && prior.sourceChecksum !== sourceChecksum)
    throw new Error('Checkpoint belongs to different portable archive contents.')
  const completed = new Set(prior?.completedSourceIds ?? []),
    failedRows: FailedRow[] = [...(prior?.failedRows ?? [])]
  let created = 0,
    updated = 0,
    skipped = 0,
    mediaReconciled = 0,
    redirects = 0
  const validationErrors: string[] = []
  // PORTABLE_COLLECTIONS is dependency-shaped (sites before publications
  // before taxonomy before content before its satellites), so process records
  // in that order regardless of manifest order: a record's references can
  // only resolve once the records it points at have been written.
  const collectionRank = new Map<string, number>(
    PORTABLE_COLLECTIONS.map((collection, index) => [collection, index]),
  )
  const ordered = [...manifest.records].sort(
    (a, b) =>
      (collectionRank.get(a.collection) ?? Number.MAX_SAFE_INTEGER) -
      (collectionRank.get(b.collection) ?? Number.MAX_SAFE_INTEGER),
  )
  // HARD-06 F6-6/F6-7: collision sets from the fresh preflight, and
  // the source->written id map the report carries.
  const rootCollisions = new Set(Object.keys(preflight.collisions)),
    blockedByCollision = new Set(Object.keys(preflight.blockedBy)),
    identicalOnTarget = new Set(
      preflight.findings
        .filter((finding) => finding.class === 'identity-identical')
        .map((finding) => finding.sourceId),
    ),
    onCollision = options.onCollision ?? 'abort',
    idMap: Record<string, string> = {},
    sourceChecksums: Record<string, string> = Object.fromEntries(
      manifest.records.map((record) => [
        `${record.collection}/${record.id}`,
        checksum(record.data),
      ]),
    )
  const noteWrittenId = (record: PortableRecord) => {
    idMap[`${record.collection}/${record.id}`] =
      store.writtenId?.(record.collection, record.id) ?? record.id
  }
  // CE05-01: per-collection outcome counts for the import report.
  // Created/updated/skipped are bumped where they happen; failed is
  // derived from failedRows at return time so every failure path
  // (unsupported, collision-blocked, exhausted retries, abort) is
  // counted exactly once.
  const collectionCounts: Record<
    string,
    { created: number; updated: number; skipped: number; failed: number }
  > = {}
  const bumpCount = (collection: string, kind: 'created' | 'updated' | 'skipped' | 'failed') => {
    const entry = (collectionCounts[collection] ??= {
      created: 0,
      updated: 0,
      skipped: 0,
      failed: 0,
    })
    entry[kind]++
  }
  const summarizeCounts = () => {
    for (const row of failedRows) bumpCount(row.collection, 'failed')
    return collectionCounts
  }
  const attempt = async (record: PortableRecord): Promise<Error | null> => {
    try {
      if (!dryRun) {
        const existing = await store.read(record.collection, record.id),
          outcome = await store.write(record.collection, record.id, record.data)
        if (existing || outcome === 'updated') {
          updated++
          bumpCount(record.collection, 'updated')
        } else {
          created++
          bumpCount(record.collection, 'created')
        }
        noteWrittenId(record)
        if (record.collection === 'media-assets') {
          await store.reconcileMedia?.(record)
          mediaReconciled++
        }
      }
      if (redirectRecord(record)) redirects++
      // A dry run writes nothing, so it must never mark a record
      // completed: a checkpoint carrying those marks would make a
      // later --apply resume skip records that were never written.
      if (!dryRun) completed.add(`${record.collection}/${record.id}`)
      return null
    } catch (error) {
      return error instanceof Error ? error : new Error('Unknown import error.')
    }
  }
  // HARD-06 F6-6 `abort`: any root collision stops the whole run
  // before any write. The report names the colliders and their
  // dependents; every other record is reported as aborted, unwritten.
  if (!dryRun && onCollision === 'abort' && rootCollisions.size > 0) {
    const firstRoot = [...rootCollisions].sort()[0]
    for (const record of ordered) {
      const sourceId = `${record.collection}/${record.id}`
      if (!isPortableCollection(record.collection)) {
        validationErrors.push(`Unsupported portable collection: ${record.collection}`)
        failedRows.push({
          sourceId,
          collection: record.collection,
          message: 'Unsupported collection.',
        })
        continue
      }
      if (completed.has(sourceId)) {
        skipped++
        bumpCount(record.collection, 'skipped')
        noteWrittenId(record)
        continue
      }
      failedRows.push({
        sourceId,
        collection: record.collection,
        message:
          preflight.collisions[sourceId] ??
          preflight.blockedBy[sourceId] ??
          `Import aborted before any write: unresolved collision at ${firstRoot}. ` +
            `Re-run with onCollision: 'skip' to import the non-colliding records.`,
      })
    }
    return {
      adapter: GENERIC_IMPORT_ADAPTER_KEY,
      dryRun,
      created: 0,
      updated: 0,
      skipped,
      mediaReconciled: 0,
      redirects: 0,
      relationshipRepairs: 0,
      failedRows,
      validationErrors,
      preflight,
      idMap,
      sourceChecksums,
      collectionCounts: summarizeCounts(),
      checkpoint: {
        runId: options.runId,
        sourceChecksum,
        frameworkVersion: 1,
        completedSourceIds: [...completed].sort(),
        failedRows,
      },
    }
  }
  const retryable: PortableRecord[] = []
  const collisionBlocked: PortableRecord[] = []
  for (const record of ordered) {
    const sourceId = `${record.collection}/${record.id}`
    if (!isPortableCollection(record.collection)) {
      validationErrors.push(`Unsupported portable collection: ${record.collection}`)
      failedRows.push({
        sourceId,
        collection: record.collection,
        message: 'Unsupported collection.',
      })
      continue
    }
    if (completed.has(sourceId)) {
      skipped++
      bumpCount(record.collection, 'skipped')
      noteWrittenId(record)
      continue
    }
    if (!dryRun && identicalOnTarget.has(sourceId)) {
      // identity-identical: the target already holds this exact
      // record — a no-op skip under either collision policy, and the
      // checkpoint may honestly mark it complete.
      skipped++
      bumpCount(record.collection, 'skipped')
      completed.add(sourceId)
      noteWrittenId(record)
      continue
    }
    if (!dryRun && (rootCollisions.has(sourceId) || blockedByCollision.has(sourceId))) {
      // `skip` policy (abort returned above): colliders and their
      // dependents are never written; they surface as named failures.
      collisionBlocked.push(record)
      continue
    }
    const failure = await attempt(record)
    if (failure) retryable.push(record)
  }
  for (const record of collisionBlocked) {
    const sourceId = `${record.collection}/${record.id}`
    failedRows.push({
      sourceId,
      collection: record.collection,
      message: preflight.collisions[sourceId] ?? preflight.blockedBy[sourceId] ?? 'Import failed.',
    })
  }
  // Deferred retries: a row whose dependency lived in the same collection
  // (a category's parent, a revision's parent) or was written later despite
  // the ordering gets another chance once its dependency exists. Retries
  // repeat until a full pass makes no progress (bounded), because chains
  // can span the collection order — a content record precedes the media
  // assets its hero reference needs, while its family and revisions can
  // only follow the content — so a single retry pass in attempt order can
  // strand a row whose target was written by a later retry in that pass.
  let pending = retryable
  const lastFailure = new Map<string, string>()
  for (let pass = 0; pass < 8 && pending.length > 0; pass++) {
    const remaining: PortableRecord[] = []
    let progress = false
    for (const record of pending) {
      const failure = await attempt(record)
      if (failure) {
        remaining.push(record)
        lastFailure.set(`${record.collection}/${record.id}`, failure.message)
      } else {
        progress = true
      }
    }
    pending = remaining
    if (!progress) break
  }
  for (const record of pending) {
    const sourceId = `${record.collection}/${record.id}`
    failedRows.push({
      sourceId,
      collection: record.collection,
      // Named collision surfacing (A04): the root collision reports its
      // finding, cascade records report their blocked-by cause, and any
      // other failure keeps its original message untouched.
      message:
        preflight.collisions[sourceId] ??
        preflight.blockedBy[sourceId] ??
        lastFailure.get(sourceId) ??
        'Import failed.',
    })
  }
  const relationshipRepairs =
    dryRun || failedRows.length ? 0 : ((await store.repairRelationships?.(manifest.records)) ?? 0)
  return {
    adapter: GENERIC_IMPORT_ADAPTER_KEY,
    dryRun,
    created,
    updated,
    skipped,
    mediaReconciled,
    redirects,
    relationshipRepairs,
    failedRows,
    validationErrors,
    preflight,
    idMap,
    sourceChecksums,
    collectionCounts: summarizeCounts(),
    checkpoint: {
      runId: options.runId,
      sourceChecksum,
      frameworkVersion: 1,
      completedSourceIds: [...completed].sort(),
      failedRows,
      ...(dryRun || failedRows.length ? {} : { completedAt: new Date().toISOString() }),
    },
  }
}

/**
 * Portable site bundles must name exactly one source site. This prevents a
 * command intended for one tenant from silently carrying another tenant's
 * records along with it.
 */
export function assertPortableSiteBoundary(manifest: PortableManifest, sourceSiteId: string) {
  const sites = manifest.records.filter((record) => record.collection === 'sites')
  if (sites.length !== 1 || sites[0]?.id !== sourceSiteId)
    throw new Error('Portable archive does not contain exactly the requested source site.')
  for (const record of manifest.records) {
    if (record.collection === 'sites') continue
    const site = record.data.site
    if (site !== undefined && String(site) !== sourceSiteId)
      throw new Error(
        `Portable archive crosses a tenant boundary at ${record.collection}/${record.id}.`,
      )
  }
}
export function portableIdentityMap(manifest: PortableManifest): Record<string, string> {
  return Object.fromEntries(
    manifest.records.map((record) => [
      `${record.collection}/${record.id}`,
      deterministicImportId(GENERIC_IMPORT_ADAPTER_KEY, `${record.collection}/${record.id}`),
    ]),
  )
}
