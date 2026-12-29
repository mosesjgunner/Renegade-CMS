import { normalizeEmailAddress } from '../../audience/contracts'
import {
  isForbiddenSourceField,
  migrationChecksum,
  migrationSlug,
  MIGRATION_DESTINATION_FIELDS,
  MIGRATION_REQUIRED_TARGETS,
  type MigrationConflictPolicy,
  type MigrationDryRunReport,
  type MigrationEnvelope,
  type MigrationFieldMapping,
  type MigrationRecordIssue,
  type MigrationRecordKind,
} from './contracts'
import { MigrationInputError, stripMarkupToText } from './parse'

/**
 * CSI-05A normalization: operator mapping -> normalized envelopes.
 * Pure (no database access) so the dry-run report, the plan
 * fingerprint and unit tests all share one code path. The service
 * layer supplies target probes (existing links, slug collisions)
 * gathered read-only; normalization itself writes nothing (M02).
 */

export function validateMigrationMapping(
  kind: MigrationRecordKind,
  mappings: readonly MigrationFieldMapping[],
): void {
  const allowed = MIGRATION_DESTINATION_FIELDS[kind]
  const seenTargets = new Set<string>()
  for (const mapping of mappings) {
    if (isForbiddenSourceField(mapping.source))
      throw new MigrationInputError(
        `Source field "${mapping.source}" is secret material (passwords, hashes, sessions, tokens). It can never be imported — remove it from the export and from the mapping.`,
      )
    if (!allowed.includes(mapping.target))
      throw new MigrationInputError(
        `Target field "${mapping.target}" is not an allowed destination for ${kind} records. Allowed: ${allowed.join(', ')}.`,
      )
    if (seenTargets.has(mapping.target))
      throw new MigrationInputError(`Target field "${mapping.target}" is mapped twice.`)
    seenTargets.add(mapping.target)
  }
  for (const required of MIGRATION_REQUIRED_TARGETS[kind])
    if (!seenTargets.has(required))
      throw new MigrationInputError(
        `${kind} records require a mapping for "${required}". Mapped targets: ${[...seenTargets].join(', ') || '(none)'}.`,
      )
}

const CONSENT_SUBSCRIBED = new Set([
  'true',
  'yes',
  '1',
  'subscribed',
  'opted-in',
  'opted_in',
  'opt-in',
  'confirmed',
  'active',
])
const CONSENT_UNSUBSCRIBED = new Set([
  'false',
  'no',
  '0',
  'unsubscribed',
  'opted-out',
  'opted_out',
  'opt-out',
  'suppressed',
  'bounced',
  'complained',
])

export function classifyConsent(raw: unknown): 'subscribed' | 'unsubscribed' | 'unknown' {
  if (raw === true) return 'subscribed'
  if (raw === false) return 'unsubscribed'
  if (typeof raw !== 'string') return 'unknown'
  const value = raw.trim().toLowerCase()
  if (CONSENT_SUBSCRIBED.has(value)) return 'subscribed'
  if (CONSENT_UNSUBSCRIBED.has(value)) return 'unsubscribed'
  // A bare ISO date in a consent column is evidence of an opt-in event.
  if (/^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(Date.parse(value))) return 'subscribed'
  return 'unknown'
}

function applyTransform(
  mapping: MigrationFieldMapping,
  raw: unknown,
): { value: unknown } | { error: string } {
  if (raw === undefined || raw === null || raw === '') return { value: undefined }
  switch (mapping.transform) {
    case 'copy':
      return { value: typeof raw === 'string' ? raw : String(raw) }
    case 'slug':
      return { value: migrationSlug(String(raw)) }
    case 'email': {
      try {
        return { value: normalizeEmailAddress(String(raw)) }
      } catch {
        return { error: `Invalid email address: ${String(raw).slice(0, 80)}` }
      }
    }
    case 'date': {
      const parsed = new Date(String(raw))
      if (Number.isNaN(parsed.getTime()))
        return { error: `Invalid date: ${String(raw).slice(0, 80)}` }
      return { value: parsed.toISOString() }
    }
    case 'number': {
      const parsed = Number(raw)
      if (!Number.isFinite(parsed)) return { error: `Invalid number: ${String(raw).slice(0, 80)}` }
      return { value: parsed }
    }
    case 'boolean':
      return { value: raw === true || ['true', 'yes', '1'].includes(String(raw).toLowerCase()) }
    case 'list': {
      // CSI-05F: a list-valued source field (e.g. a post's tag
      // names). Arrays pass through as trimmed non-empty strings; a
      // single string is split on commas (the CSV-shaped form).
      const items = Array.isArray(raw) ? raw : String(raw).split(',')
      return {
        value: items.map((item) => String(item).trim()).filter((item) => item.length > 0),
      }
    }
    case 'consent':
      return { value: classifyConsent(raw) }
    default:
      return { value: raw }
  }
}

const TEXT_SANITIZED_TARGETS = new Set(['title', 'name', 'description', 'displayName'])

export type NormalizeResult = {
  envelopes: MigrationEnvelope[]
  invalid: MigrationRecordIssue[]
  duplicates: MigrationRecordIssue[]
  /** Source fields present in the data but not mapped (aggregate, per field). */
  unmappedFields: string[]
  unstableIdCount: number
}

export function normalizeRows(input: {
  kind: MigrationRecordKind
  rows: readonly Record<string, unknown>[]
  mappings: readonly MigrationFieldMapping[]
  sourceSystem: string
  sourceInstance: string
  /** externalId -> display name, resolved across the plan's member/author datasets. */
  authorNames?: ReadonlyMap<string, string>
}): NormalizeResult {
  validateMigrationMapping(input.kind, input.mappings)
  const envelopes: MigrationEnvelope[] = []
  const invalid: MigrationRecordIssue[] = []
  const duplicates: MigrationRecordIssue[] = []
  const seen = new Set<string>()
  const mappedSources = new Set(input.mappings.map((mapping) => mapping.source))
  const allFields = new Set<string>()
  for (const row of input.rows) for (const key of Object.keys(row)) allFields.add(key)
  let unstableIdCount = 0

  input.rows.forEach((row, index) => {
    const fields: Record<string, unknown> = {}
    let rowError: string | null = null
    for (const mapping of input.mappings) {
      const result = applyTransform(mapping, row[mapping.source])
      if ('error' in result) {
        rowError = result.error
        break
      }
      if (result.value !== undefined) {
        fields[mapping.target] =
          typeof result.value === 'string' && TEXT_SANITIZED_TARGETS.has(mapping.target)
            ? stripMarkupToText(result.value)
            : result.value
      }
    }
    // Plain-text destinations never carry markup (CSI-05 §6).
    if (typeof fields.body === 'string' && input.kind !== 'post')
      fields.body = stripMarkupToText(fields.body)
    // Consent defaults to unknown = NOT subscribed whenever the
    // source gives no usable evidence (CSI-05 §5).
    if (input.kind === 'member' && typeof fields.consentState !== 'string')
      fields.consentState = 'unknown'
    let externalId = typeof fields.externalId === 'string' ? fields.externalId : ''
    delete fields.externalId
    if (!externalId) {
      // No stable source ID: canonicalize deterministically from the
      // row content (CSI-05 §4 unstable-ID rule). Identical input
      // re-derives the identical ID, so reruns stay idempotent; the
      // report counts these so the operator knows the IDs are
      // content-derived, not source-stable.
      externalId = `row:${migrationChecksum(row).slice('sha256:'.length, 'sha256:'.length + 24)}`
      unstableIdCount++
    }
    if (rowError) {
      invalid.push({ code: 'migration.row_invalid', externalId, message: rowError })
      return
    }
    for (const required of MIGRATION_REQUIRED_TARGETS[input.kind]) {
      if (fields[required] === undefined || fields[required] === '') {
        invalid.push({
          code: 'migration.row_missing_required',
          externalId,
          message: `Row ${index + 1} is missing required destination field "${required}".`,
        })
        return
      }
    }
    if (seen.has(externalId)) {
      duplicates.push({
        code: 'migration.duplicate_source_id',
        externalId,
        message: `Source ID ${externalId} appears more than once; the first occurrence wins.`,
      })
      return
    }
    seen.add(externalId)
    const authorRef = typeof fields.authorRef === 'string' ? fields.authorRef : undefined
    const parentRef =
      input.kind === 'forum'
        ? (fields.parentRef as string | undefined)
        : input.kind === 'reply'
          ? (fields.parentRef as string | undefined)
          : undefined
    const visibilityRaw = typeof fields.visibility === 'string' ? fields.visibility : undefined
    if (input.kind === 'topic') delete fields.visibility
    envelopes.push({
      sourceSystem: input.sourceSystem,
      sourceInstance: input.sourceInstance,
      recordType: input.kind,
      externalId,
      parentExternalId: parentRef,
      authorRef,
      authorDisplayName: authorRef ? input.authorNames?.get(authorRef) : undefined,
      sourceChecksum: migrationChecksum({ kind: input.kind, externalId, fields }),
      sourceCreatedAt: typeof fields.createdAt === 'string' ? fields.createdAt : undefined,
      accessClass:
        visibilityRaw === 'public'
          ? 'public'
          : visibilityRaw === 'members' || visibilityRaw === 'member-only'
            ? 'members'
            : visibilityRaw === 'private'
              ? 'private'
              : 'unknown',
      rights: 'unknown',
      fields,
    })
  })

  return {
    envelopes,
    invalid,
    duplicates,
    unmappedFields: [...allFields].filter((field) => !mappedSources.has(field)).sort(),
    unstableIdCount,
  }
}

export type TargetProbe = {
  /** idempotency key -> source checksum already written. */
  existingLinks: ReadonlyMap<string, string>
  /** CSI-05G: ledger records (type + external ID) for the missing-from-source set difference. */
  existingLinkRecords?: readonly { recordType: string; externalId: string }[]
  /** `kind:slug` pairs that exist on the target site but were NOT written by this engine. */
  foreignSlugCollisions: ReadonlySet<string>
  /** Checksum of the probed target state, folded into the plan fingerprint. */
  targetFingerprint: string
}

export function buildDryRunReport(input: {
  envelopes: readonly MigrationEnvelope[]
  invalid: readonly MigrationRecordIssue[]
  duplicates: readonly MigrationRecordIssue[]
  unmappedFields: readonly string[]
  conflictPolicy: MigrationConflictPolicy
  probe: TargetProbe
  keyOf: (envelope: MigrationEnvelope) => string
  slugOf: (envelope: MigrationEnvelope) => string | null
}): MigrationDryRunReport {
  const conflicts: MigrationRecordIssue[] = []
  const unsupported: MigrationRecordIssue[] = input.unmappedFields.map((field) => ({
    code: 'migration.unmapped_field',
    externalId: null,
    message: `Source field "${field}" is not mapped and will not be imported.`,
  }))
  const rightsFlags: MigrationRecordIssue[] = []
  const consent = { subscribedWithEvidence: 0, unsubscribed: 0, unknown: 0 }
  let importable = 0
  for (const envelope of input.envelopes) {
    const existing = input.probe.existingLinks.get(input.keyOf(envelope))
    if (existing !== undefined && existing !== envelope.sourceChecksum)
      conflicts.push({
        code: 'migration.changed_since_import',
        externalId: envelope.externalId,
        message: `${envelope.recordType} ${envelope.externalId} was already imported from different source content. Policy "${input.conflictPolicy}" decides at run time; nothing is overwritten silently.`,
      })
    const slug = input.slugOf(envelope)
    if (slug && input.probe.foreignSlugCollisions.has(`${envelope.recordType}:${slug}`))
      conflicts.push({
        code: 'migration.foreign_slug_collision',
        externalId: envelope.externalId,
        message: `A ${envelope.recordType} with slug "${slug}" already exists on the destination site and was not written by an import.`,
      })
    if (envelope.recordType === 'member') {
      const state = envelope.fields.consentState
      if (state === 'subscribed') consent.subscribedWithEvidence++
      else if (state === 'unsubscribed') consent.unsubscribed++
      else consent.unknown++
    }
    if (envelope.rights === 'unknown' && envelope.accessClass === 'public')
      rightsFlags.push({
        code: 'migration.rights_unverified',
        externalId: envelope.externalId,
        message: `${envelope.recordType} ${envelope.externalId} is public at the source with unverified republication rights; it imports staged (unpublished) and needs operator review before publish.`,
      })
    if (existing === undefined || existing !== envelope.sourceChecksum) importable++
  }
  const totals: Record<string, number> = {}
  for (const envelope of input.envelopes)
    totals[envelope.recordType] = (totals[envelope.recordType] ?? 0) + 1
  const fingerprint = migrationChecksum({
    envelopes: input.envelopes.map((envelope) => envelope.sourceChecksum).sort(),
    conflicts: conflicts.map((conflict) => conflict.externalId).sort(),
    targetFingerprint: input.probe.targetFingerprint,
  })
  // CSI-05G delta classification (Half A item 1): new / changed /
  // unchanged come from the ledger probe; missing-from-source is the
  // set difference between the ledger records for this source
  // instance and this plan's envelope keys. Report only — nothing in
  // this computation writes, deletes or stages anything.
  const deltaByType: Record<
    string,
    { new: number; changed: number; unchanged: number; missingFromSource: number }
  > = {}
  const deltaCase = (type: string) =>
    (deltaByType[type] ??= { new: 0, changed: 0, unchanged: 0, missingFromSource: 0 })
  const delta = { new: 0, changed: 0, unchanged: 0, missingFromSource: 0 }
  const envelopeKeys = new Set<string>()
  for (const envelope of input.envelopes) {
    envelopeKeys.add(`${envelope.recordType}:${envelope.externalId}`)
    const existing = input.probe.existingLinks.get(input.keyOf(envelope))
    if (existing === undefined) {
      delta.new++
      deltaCase(envelope.recordType).new++
    } else if (existing === envelope.sourceChecksum) {
      delta.unchanged++
      deltaCase(envelope.recordType).unchanged++
    } else {
      delta.changed++
      deltaCase(envelope.recordType).changed++
    }
  }
  const missing: { recordType: string; externalId: string }[] = []
  for (const record of input.probe.existingLinkRecords ?? []) {
    if (envelopeKeys.has(`${record.recordType}:${record.externalId}`)) continue
    missing.push({ recordType: record.recordType, externalId: record.externalId })
    delta.missingFromSource++
    deltaCase(record.recordType).missingFromSource++
  }
  missing.sort((a, b) =>
    `${a.recordType}:${a.externalId}`.localeCompare(`${b.recordType}:${b.externalId}`),
  )
  const deltaReport = {
    isDelta: input.probe.existingLinks.size > 0,
    ...delta,
    byType: deltaByType,
    missing,
  }
  return {
    canonicalWrites: 0,
    totals,
    delta: deltaReport,
    charter: {
      scope:
        'One migration project: one destination site and one source instance, imported through the plan -> approve -> run -> per-run publish flow.',
      formatVersion: 1,
      unresolvedCount: input.invalid.length + input.duplicates.length,
      mapping: {
        M14: 'Owned-domain cutover only: the cutover checklist moves the community address to a domain its owner controls, preserves migrated slugs/legacy URLs, and sets no unsafe or cyclic redirects; external social URLs are covered by announcements, never redirects.',
        M15: 'Incremental delta sync preserves local edits (the update policy refuses over a locally edited record), detects missing-from-source data in the delta report, and deletion is disabled and explained: missing-from-source records are reported only, never deleted.',
        M22: 'Restore/retry creates no duplicate external side effects: the ledger makes re-runs idempotent, and already-executed sends (invitations, emails, announcements) are explicitly non-reversible — a correction is a new message.',
        M23: 'This report is the final migration report: it carries scope, format version, all counts including the four delta cases, unresolved records (invalid + duplicates), privacy/consent decisions (the consent counts on this report), and the evidence trail (plan fingerprint, conflicts and rights flags).',
      },
    },
    importable,
    invalid: [...input.invalid],
    duplicates: [...input.duplicates],
    unsupported,
    conflicts,
    consent,
    rightsFlags,
    fingerprint,
  }
}
