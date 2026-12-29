import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CUTOVER_CANNOT_BE_UNDONE,
  CUTOVER_CHECKLIST_TASKS,
  CUTOVER_MAIL_GUARDRAIL,
  CUTOVER_MANUAL_TASKS,
  CUTOVER_REVERSAL_TASKS,
} from '../../src/modules/portability/migration/cutover'
import { migrationIdempotencyKey } from '../../src/modules/portability/migration/contracts'
import { buildDryRunReport, normalizeRows } from '../../src/modules/portability/migration/normalize'

/**
 * CSI-05G unit proof:
 *  A1 (pure half) — the delta classification reconciles: the four
 *     cases sum to the plan's source totals, and unchanged + changed
 *     + missing-from-source sum to the ledger totals.
 *  A3 (route inventory) — exactly one publish route exists in the
 *     Migration Center, and it is per-run; no bulk publish surface.
 *  A6 — the report carries the charter M14/M15/M22/M23 mapping.
 *  B2 — the shipped checklist contains the mail guardrail and the
 *     cannot-be-undone list in substance.
 */

const memberMappings = [
  { source: 'id', target: 'externalId', transform: 'copy' as const },
  { source: 'email', target: 'email', transform: 'email' as const },
  { source: 'name', target: 'displayName', transform: 'copy' as const },
]

function envelopesFor(rows: Record<string, unknown>[]) {
  return normalizeRows({
    kind: 'member',
    rows,
    mappings: memberMappings,
    sourceSystem: 'generic',
    sourceInstance: 'example-community',
  }).envelopes
}

describe('CSI-05G delta report (A1, pure)', () => {
  const v1 = envelopesFor([
    { id: 'u1', email: 'a@example.test', name: 'Alice' },
    { id: 'u2', email: 'b@example.test', name: 'Bob' },
    { id: 'u3', email: 'c@example.test', name: 'Carol' },
  ])
  const checksumById = new Map(v1.map((e) => [e.externalId, e.sourceChecksum]))
  // v2: u1 unchanged, u2 changed, u4 new; u3 missing from source.
  const v2 = envelopesFor([
    { id: 'u1', email: 'a@example.test', name: 'Alice' },
    { id: 'u2', email: 'b@example.test', name: 'Bob Changed' },
    { id: 'u4', email: 'd@example.test', name: 'Dan' },
  ])
  const keyOf = (envelope: (typeof v2)[number]) =>
    migrationIdempotencyKey({
      siteId: 'site-1',
      sourceInstance: 'example-community',
      recordType: envelope.recordType,
      externalId: envelope.externalId,
    })
  const report = buildDryRunReport({
    envelopes: v2,
    invalid: [],
    duplicates: [],
    unmappedFields: [],
    conflictPolicy: 'update',
    probe: {
      existingLinks: new Map(
        v1.map((e) => [keyOf(e), checksumById.get(e.externalId)!] as [string, string]),
      ),
      existingLinkRecords: v1.map((e) => ({
        recordType: e.recordType,
        externalId: e.externalId,
      })),
      foreignSlugCollisions: new Set(),
      targetFingerprint: 'sha256:target',
    },
    keyOf,
    slugOf: () => null,
  })

  it('classifies all four cases exactly', () => {
    expect(report.delta).toBeDefined()
    expect(report.delta!.isDelta).toBe(true)
    expect(report.delta!.new).toBe(1)
    expect(report.delta!.changed).toBe(1)
    expect(report.delta!.unchanged).toBe(1)
    expect(report.delta!.missingFromSource).toBe(1)
    expect(report.delta!.missing).toEqual([{ recordType: 'member', externalId: 'u3' }])
    expect(report.delta!.byType.member).toEqual({
      new: 1,
      changed: 1,
      unchanged: 1,
      missingFromSource: 1,
    })
  })

  it('reconciles against source totals and ledger totals', () => {
    const delta = report.delta!
    // Source side: every envelope in the new plan is new, changed or unchanged.
    expect(delta.new + delta.changed + delta.unchanged).toBe(v2.length)
    expect(delta.new + delta.changed + delta.unchanged).toBe(report.totals.member)
    // Ledger side: every prior ledger record is unchanged, changed or missing.
    expect(delta.unchanged + delta.changed + delta.missingFromSource).toBe(v1.length)
  })

  it('a first plan (empty ledger) is not a delta and reports everything new', () => {
    const first = buildDryRunReport({
      envelopes: v1,
      invalid: [],
      duplicates: [],
      unmappedFields: [],
      conflictPolicy: 'skip',
      probe: {
        existingLinks: new Map(),
        existingLinkRecords: [],
        foreignSlugCollisions: new Set(),
        targetFingerprint: 'sha256:empty',
      },
      keyOf,
      slugOf: () => null,
    })
    expect(first.delta!.isDelta).toBe(false)
    expect(first.delta!.new).toBe(3)
    expect(first.delta!.missingFromSource).toBe(0)
  })

  it('A6: the report carries the charter mapping with scope, version and unresolved count', () => {
    expect(report.charter).toBeDefined()
    expect(report.charter!.formatVersion).toBe(1)
    expect(report.charter!.scope).toContain('source instance')
    expect(report.charter!.unresolvedCount).toBe(0)
    expect(report.charter!.mapping.M14).toContain('Owned-domain')
    expect(report.charter!.mapping.M15).toContain('deletion is disabled')
    expect(report.charter!.mapping.M22).toContain('non-reversible')
    expect(report.charter!.mapping.M23).toContain('four delta cases')
  })
})

describe('CSI-05G per-run publish inventory (A3)', () => {
  const runsDir = join(process.cwd(), 'src/app/(frontend)/api/migration/center/runs')
  it('exactly one publish route exists, addressed by a single runId', () => {
    const entries = readdirSync(runsDir, { recursive: true }).map(String)
    const publishRoutes = entries.filter((entry) => entry.endsWith(join('publish', 'route.ts')))
    expect(publishRoutes).toEqual([join('[runId]', 'publish', 'route.ts')])
  })
  it('no service function publishes more than one run', () => {
    const service = readFileSync(
      join(process.cwd(), 'src/modules/portability/migration/service.ts'),
      'utf8',
    )
    expect(service.match(/export async function publishMigrationRun/g)).toHaveLength(1)
    expect(service).not.toMatch(/publishAll|publishRuns|bulkPublish/)
  })
})

describe('CSI-05G cutover checklist content (B2)', () => {
  const allText = CUTOVER_MANUAL_TASKS.map((task) => `${task.title} ${task.detail}`).join('\n')
  it('contains the mail guardrail in substance: MX / SPF / DKIM / DMARC never touched', () => {
    expect(CUTOVER_MAIL_GUARDRAIL).toContain('MX')
    expect(CUTOVER_MAIL_GUARDRAIL).toContain('SPF')
    expect(CUTOVER_MAIL_GUARDRAIL).toContain('DKIM')
    expect(CUTOVER_MAIL_GUARDRAIL).toContain('DMARC')
    expect(CUTOVER_MAIL_GUARDRAIL).toContain('NEVER touches mail records')
    expect(CUTOVER_MAIL_GUARDRAIL).toContain('renegadeparty.org')
    expect(allText).toContain(CUTOVER_MAIL_GUARDRAIL)
  })
  it('contains every cannot-be-undone item', () => {
    for (const item of CUTOVER_CANNOT_BE_UNDONE) expect(allText).toContain(item)
    expect(CUTOVER_CANNOT_BE_UNDONE).toHaveLength(5)
  })
  it('carries the full §3 sequence and the full §4 reversal procedure', () => {
    expect(CUTOVER_CHECKLIST_TASKS).toHaveLength(12)
    expect(CUTOVER_REVERSAL_TASKS).toHaveLength(8)
    expect(CUTOVER_MANUAL_TASKS).toHaveLength(20)
    expect(new Set(CUTOVER_MANUAL_TASKS.map((task) => task.kind))).toEqual(
      new Set(['cutover', 'cutover-reversal']),
    )
    // Unique (kind, title) pairs — the manual-task table's own key.
    expect(new Set(CUTOVER_MANUAL_TASKS.map((task) => `${task.kind}:${task.title}`)).size).toBe(20)
    expect(allText).toContain('No snapshot, no cutover')
    expect(allText).toContain('There is no unpublish button and no run rollback')
    expect(allText).toContain('No real domain')
  })
})
