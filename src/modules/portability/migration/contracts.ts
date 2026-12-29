import { createHash } from 'node:crypto'

/**
 * CSI-05A — generic CSV/JSON migration foundation contracts.
 *
 * This module extends the existing generic import framework
 * (`../contracts.ts`: discoverImport / previewMapping /
 * validateImportPlan / executeImport, the IMPORT_ADAPTERS honesty
 * register, checksum + deterministicImportId) with the durable,
 * operator-facing layer the baseline audit found missing: migration
 * projects, immutable plans, checkpointed runs, a dedicated CSV/JSON
 * importer, and allowlisted destination writers. It is NOT a second
 * import engine: normalization produces the framework's SourceRecord
 * shape, plan validation reuses the framework's hard rules (imports
 * never enroll marketing or finalize finance), and the CE-05
 * portability machinery is untouched.
 */

export const MIGRATION_FRAMEWORK_VERSION = 1

/** Record kinds the generic adapter can normalize in this slice. */
export type MigrationRecordKind =
  | 'suppression'
  | 'member'
  | 'post'
  | 'forum-section'
  | 'forum'
  | 'topic'
  | 'reply'

/**
 * Dependency order (CSI-05 §4): suppressions land before any member
 * record so no sending surface can ever meet an unsuppressed import;
 * structure before author references before content before replies.
 */
export const MIGRATION_KIND_ORDER: readonly MigrationRecordKind[] = [
  'suppression',
  'forum-section',
  'forum',
  'member',
  'post',
  'topic',
  'reply',
]

export type MigrationFieldTransform =
  | 'copy'
  | 'date'
  | 'slug'
  | 'email'
  | 'consent'
  | 'number'
  | 'boolean'
  | 'list'

export type MigrationFieldMapping = {
  source: string
  target: string
  transform: MigrationFieldTransform
  required?: boolean
}

/**
 * The destination allowlist. A mapping may only name a target listed
 * here for the dataset's kind; writers switch on the kind and write
 * exactly these fields to exactly one canonical destination each.
 * There is no arbitrary collection-name write path (CSI-05 §4).
 */
export const MIGRATION_DESTINATION_FIELDS: Readonly<
  Record<MigrationRecordKind, readonly string[]>
> = {
  suppression: ['externalId', 'email', 'reason', 'occurredAt'],
  member: ['externalId', 'email', 'displayName', 'consentState', 'createdAt'],
  post: [
    'externalId',
    'title',
    'body',
    'excerpt',
    'slug',
    'authorRef',
    'legacyUrl',
    'createdAt',
    // CSI-05F: tag names carried from a source that declares tags
    // preserved (Ghost); the post writer resolves them to the
    // canonical tags taxonomy. Adapters that supply no tags field
    // are unaffected.
    'tags',
  ],
  'forum-section': ['externalId', 'name', 'slug', 'description', 'sortOrder'],
  forum: ['externalId', 'name', 'slug', 'description', 'sectionRef', 'parentRef', 'sortOrder'],
  topic: ['externalId', 'title', 'body', 'forumRef', 'authorRef', 'visibility', 'createdAt'],
  reply: ['externalId', 'body', 'topicRef', 'parentRef', 'authorRef', 'createdAt'],
}

export const MIGRATION_REQUIRED_TARGETS: Readonly<Record<MigrationRecordKind, readonly string[]>> =
  {
    suppression: ['email'],
    member: ['email'],
    post: ['title'],
    'forum-section': ['name'],
    forum: ['name'],
    topic: ['title', 'forumRef'],
    reply: ['body', 'topicRef'],
  }

/** Canonical destination collection per kind (writers are allowlisted to these). */
export const MIGRATION_DESTINATION_COLLECTION: Readonly<Record<MigrationRecordKind, string>> = {
  suppression: 'suppressions',
  member: 'contacts',
  post: 'content',
  'forum-section': 'forum-sections',
  forum: 'forums',
  topic: 'discussions',
  reply: 'discussion-posts',
}

/**
 * Secret-material source fields are rejected outright (CSI-05 §5):
 * passwords, password hashes, session material, tokens, API keys and
 * recovery material never cross an import boundary in any form.
 * Matching is segment-based (snake_case / camelCase / PascalCase all
 * split) so `password_hash`, `passwordHash` and `PasswordHash` are
 * the same refusal. An `emailHash` is a digest of an address, not
 * credential material, and stays mappable.
 */
const forbiddenSourceSegments = new Set([
  'password',
  'passwords',
  'passwd',
  'pwd',
  'secret',
  'secrets',
  'credential',
  'credentials',
  'session',
  'sessions',
  'cookie',
  'cookies',
  'salt',
  'mfa',
  'otp',
  'apikey',
])
const sourceFieldSegments = (field: string): string[] =>
  field
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
export function isForbiddenSourceField(field: string): boolean {
  const segments = sourceFieldSegments(field)
  if (segments.some((segment) => forbiddenSourceSegments.has(segment))) return true
  if (segments.includes('api') && segments.includes('key')) return true
  if (segments.includes('private') && segments.includes('key')) return true
  if (segments.includes('recovery') && (segments.includes('code') || segments.includes('key')))
    return true
  // A bare token is material; a token digest/prefix/count is metadata
  // (the CE-05 portable-key guard's distinction, extended by 'count').
  const tokenIndex = segments.indexOf('token')
  if (tokenIndex >= 0) {
    const next = segments[tokenIndex + 1]
    if (next !== 'hash' && next !== 'prefix' && next !== 'count') return true
  }
  // Any hash of a password is password material, whatever it is named.
  if (segments.includes('hash') && segments.some((s) => s.includes('pass'))) return true
  if (segments.some((s) => s === 'passwordhash' || s === 'passwdhash')) return true
  return false
}

/** Normalized envelope (CSI-05 §4): one per source record in a plan. */
export type MigrationEnvelope = {
  sourceSystem: string
  sourceInstance: string
  recordType: MigrationRecordKind
  externalId: string
  parentExternalId?: string
  authorRef?: string
  authorDisplayName?: string
  sourceChecksum: string
  sourceCreatedAt?: string
  sourceUpdatedAt?: string
  accessClass: 'public' | 'members' | 'private' | 'unknown'
  rights: 'owned' | 'licensed' | 'unknown'
  /** Destination fields after mapping + transforms (allowlisted keys only). */
  fields: Record<string, unknown>
}

export type MigrationRecordIssue = {
  code: string
  externalId: string | null
  message: string
}

/**
 * Artifact kinds: every MigrationRecordKind is a single-kind dataset
 * uploaded directly. CSI-05B adds adapter bundle kinds — one supplied
 * file an adapter's pre-conversion splits into several record-kind
 * datasets BEFORE the intake gate (normalization, forbidden-field
 * refusal, dry run, pinned approval) sees them. A bundle kind never
 * reaches a destination writer itself.
 */
export type MigrationArtifactKind =
  | MigrationRecordKind
  | 'facebook-group-bundle'
  | 'bbpress-bundle'
  | 'discourse-bundle'
  | 'phpbb-bundle'
  | 'ghost-export-bundle'

/**
 * A manual handoff task (CSI-05 §7): a step with no supported
 * automated path. It is an operator to-do with copy/assets/due hint —
 * never a delivery, never logged as provider-verified. Sending
 * invitations is CSI-05H; tasks produced here are preparation only.
 */
export type MigrationManualTask = {
  kind: string
  title: string
  detail: string
  copy?: string
}

/**
 * CSI-05G delta classification for one plan, keyed by the ledger
 * idempotency key (site + source instance + record type + external
 * ID). `missingFromSource` records exist in the ledger but not in
 * this plan's envelopes: they are REPORTED ONLY — no writer, no
 * deletion, no staging change ever follows from this section
 * (charter §4 / M15: deletion authority is never assumed).
 */
export type MigrationDeltaCaseCounts = {
  new: number
  changed: number
  unchanged: number
  missingFromSource: number
}
export type MigrationDeltaReport = MigrationDeltaCaseCounts & {
  /** True when this plan's project already has imported records / a prior completed run. */
  isDelta: boolean
  byType: Record<string, MigrationDeltaCaseCounts>
  /** Ledger records absent from this plan, listed by type with their external IDs. */
  missing: { recordType: string; externalId: string }[]
}

/**
 * CSI-05G charter evidence mapping (M14/M15/M22/M23), carried on the
 * final migration report so the report itself states scope, format
 * version, the four delta cases, unresolved records, privacy/consent
 * decisions and the evidence trail (M23).
 */
export type MigrationCharterReport = {
  scope: string
  formatVersion: number
  unresolvedCount: number
  mapping: { M14: string; M15: string; M22: string; M23: string }
}

export type MigrationDryRunReport = {
  /** Canonical writes performed by the dry run. Always zero (M02). */
  canonicalWrites: 0
  totals: Record<string, number>
  /** CSI-05G: four-case delta classification (present on reports built by buildDryRunReport). */
  delta?: MigrationDeltaReport
  /** CSI-05G: charter M14/M15/M22/M23 evidence mapping. */
  charter?: MigrationCharterReport
  importable: number
  invalid: MigrationRecordIssue[]
  duplicates: MigrationRecordIssue[]
  unsupported: MigrationRecordIssue[]
  conflicts: MigrationRecordIssue[]
  consent: { subscribedWithEvidence: number; unsubscribed: number; unknown: number }
  rightsFlags: MigrationRecordIssue[]
  /** CSI-05B: the registered adapter that produced this plan (its register key). */
  adapterKey?: string
  /** CSI-05B: manual handoff tasks the adapter raised for this plan (persisted on the plan). */
  manualTasks?: MigrationManualTask[]
  /** Plan fingerprint: binds mapping + envelopes + target state (CE-05 expectPreflight pattern). */
  fingerprint: string
}

/**
 * CSI-05B adapter pre-conversion output. An adapter turns supplied
 * source material into generic per-kind datasets; the existing
 * intake gate (normalize → dry run → pinned approval → writers)
 * processes them exactly like a direct CSV/JSON upload. Outcomes
 * reconcile (CSI-05 M03): every source record an adapter saw is
 * accounted as a converted dataset row, a rejection, a duplicate,
 * or an unresolved record — generated records (e.g. a welcome post
 * an adapter synthesizes from the group description) are reported
 * in `generated`, never counted as source records.
 */
export type MigrationConvertedDataset = {
  kind: MigrationRecordKind
  rows: Record<string, unknown>[]
}
export type MigrationAdapterConversion = {
  datasets: MigrationConvertedDataset[]
  rejected: MigrationRecordIssue[]
  duplicates: MigrationRecordIssue[]
  unresolved: MigrationRecordIssue[]
  manualTasks: MigrationManualTask[]
  warnings: string[]
  sourceRecords: number
  generated: number
  /**
   * Per-record access class / rights an adapter determined from
   * source material the generic mapping cannot express (e.g. a
   * group-level visibility cap, M08). Applied to envelopes after
   * normalization. Adapter obligation: a value here may only ever
   * narrow visibility relative to the source material's own
   * semantics — unknown/private source material must never be
   * labeled public (the Facebook Groups adapter enforces this by
   * capping every record at the group's own visibility).
   */
  accessClassByExternalId?: Record<string, MigrationEnvelope['accessClass']>
  rightsByExternalId?: Record<string, MigrationEnvelope['rights']>
  /**
   * Author display names the adapter found in the supplied material
   * (external author ID -> display name), merged into the plan's
   * attribution evidence. Attribution only — never an account (§5).
   */
  authorNames?: Record<string, string>
}

export type MigrationConflictPolicy = 'skip' | 'update' | 'copy' | 'manual-review'

export type MigrationRunCounts = {
  created: number
  updated: number
  skipped: number
  conflicts: number
  failed: number
  total: number
}

export type MigrationCheckpoint = {
  completedSourceIds: string[]
  failedRows: { sourceId: string; message: string }[]
}

/** The CSI-05 §4 idempotency key, as a single comparable string. */
export const migrationIdempotencyKey = (input: {
  siteId: string
  sourceInstance: string
  recordType: string
  externalId: string
}) => `${input.siteId}:${input.sourceInstance}:${input.recordType}:${input.externalId}`

const canonicalJson = (value: unknown): string =>
  value === null || typeof value !== 'object'
    ? JSON.stringify(value)
    : Array.isArray(value)
      ? `[${value.map(canonicalJson).join(',')}]`
      : `{${Object.keys(value as Record<string, unknown>)
          .sort()
          .map(
            (key) =>
              `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`,
          )
          .join(',')}}`

export const migrationChecksum = (value: unknown) =>
  `sha256:${createHash('sha256').update(canonicalJson(value)).digest('hex')}`

/** Bounded slug derivation shared by writers (never invents uniqueness). */
export function migrationSlug(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120)
  return slug || 'imported'
}
