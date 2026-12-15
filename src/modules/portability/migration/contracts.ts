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
  post: ['externalId', 'title', 'body', 'excerpt', 'slug', 'authorRef', 'legacyUrl', 'createdAt'],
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

export type MigrationDryRunReport = {
  /** Canonical writes performed by the dry run. Always zero (M02). */
  canonicalWrites: 0
  totals: Record<string, number>
  importable: number
  invalid: MigrationRecordIssue[]
  duplicates: MigrationRecordIssue[]
  unsupported: MigrationRecordIssue[]
  conflicts: MigrationRecordIssue[]
  consent: { subscribedWithEvidence: number; unsubscribed: number; unknown: number }
  rightsFlags: MigrationRecordIssue[]
  /** Plan fingerprint: binds mapping + envelopes + target state (CE-05 expectPreflight pattern). */
  fingerprint: string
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
