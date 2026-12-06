import type {
  ImportAdapterKey,
  ImportCheckpoint,
  PortableManifest,
  PortableRecord,
} from './contracts'
import { checksum, deterministicImportId, validatePortableManifest } from './contracts'
import { preflightPortableManifest, type PortablePreflightReport } from './preflight'
export { preflightPortableManifest } from './preflight'
export type {
  PortableCollisionFinding,
  PortablePreflightReport,
  CollisionClass,
  CollisionOption,
} from './preflight'

/** Collections that describe a site and can safely cross an installation boundary. */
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
}
const redirectRecord = (record: PortableRecord) =>
  record.collection === 'taxonomy-redirects' ||
  (typeof record.data.legacyUrl === 'string' && typeof record.data.canonicalPath === 'string')

export async function importPortableManifest(
  manifest: PortableManifest,
  store: PortableStore,
  options: { dryRun?: boolean; checkpoint?: PortabilityCheckpoint; runId: string },
): Promise<ImportExecutionReport> {
  validatePortableManifest(manifest)
  // RC4-02 (A04): preflight is read-only detection + reporting. It runs
  // before any write and NEVER changes which records are attempted: a
  // colliding record is still written (and still fails) exactly as
  // before — only its failure surfacing changes, from the raw database
  // error to the named finding. A preflight failure must not change
  // import behaviour either, so it degrades to an empty report.
  let preflight: PortablePreflightReport = { findings: [], blockedBy: {}, collisions: {} }
  try {
    preflight = await preflightPortableManifest(manifest, store)
  } catch {
    preflight = { findings: [], blockedBy: {}, collisions: {} }
  }
  const dryRun = options.dryRun ?? true,
    sourceChecksum = checksum(manifest.records),
    prior = options.checkpoint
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
  const attempt = async (record: PortableRecord): Promise<Error | null> => {
    try {
      if (!dryRun) {
        const existing = await store.read(record.collection, record.id),
          outcome = await store.write(record.collection, record.id, record.data)
        if (existing || outcome === 'updated') updated++
        else created++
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
  const retryable: PortableRecord[] = []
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
      continue
    }
    const failure = await attempt(record)
    if (failure) retryable.push(record)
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
    adapter: 'json-csv',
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
      deterministicImportId('json-csv', `${record.collection}/${record.id}`),
    ]),
  )
}
