import type { Payload } from 'payload'
import { executeDbQuery } from '../../community/db-query'
import type {
  MigrationArtifactKind,
  MigrationCheckpoint,
  MigrationConflictPolicy,
  MigrationManualTask,
  MigrationRecordKind,
  MigrationRunCounts,
} from './contracts'
import type { MigrationDryRunReport } from './contracts'

/**
 * CSI-05A ledger store — plain SQL over the migration_* tables
 * (migration 20261214_120000). The community raw-SQL precedent
 * (groups/polls) applies: these tables are the migration system's
 * own bookkeeping, never Payload collections. Canonical destination
 * writes go through the writers module, not through here.
 */

export type MigrationProjectRow = {
  id: string
  siteId: string
  sourceSystem: string
  sourceInstance: string
  purpose: string
  authorizationNote: string
  createdById: string | null
  status: string
  createdAt: string
}

export type MigrationArtifactRow = {
  id: string
  projectId: string
  format: 'csv' | 'json'
  recordKind: MigrationArtifactKind
  byteSize: number
  rowCount: number
  sourceChecksum: string
  headers: string[]
  sourceText: string
  expiresAt: string
  createdAt: string
}

export type MigrationPlanRow = {
  id: string
  projectId: string
  version: number
  artifactIds: string[]
  mapping: Record<string, unknown>
  conflictPolicy: MigrationConflictPolicy
  fingerprint: string
  dryRunReport: MigrationDryRunReport
  status: 'draft' | 'approved' | 'superseded'
  approvedById: string | null
  approvedAt: string | null
  createdAt: string
}

export type MigrationRunRow = {
  id: string
  planId: string
  projectId: string
  siteId: string
  status: 'queued' | 'running' | 'paused' | 'cancelled' | 'completed' | 'failed'
  checkpoint: MigrationCheckpoint
  counts: Partial<MigrationRunCounts>
  startedAt: string | null
  finishedAt: string | null
  heartbeatAt: string | null
  publishApprovedById: string | null
  publishApprovedAt: string | null
  publishedAt: string | null
  createdById: string | null
  createdAt: string
}

export type MigrationLinkRow = {
  id: string
  siteId: string
  sourceSystem: string
  sourceInstance: string
  recordType: string
  externalId: string
  targetCollection: string
  targetId: string
  sourceChecksum: string
  writtenChecksum: string | null
  /** The target record's updatedAt as observed at write time — the local-edit tripwire for approved updates. */
  writtenUpdatedAt: string | null
  runId: string | null
  updatedAt: string
}

type Raw = Record<string, unknown>
const str = (value: unknown) => (value == null ? null : String(value))
const reqStr = (value: unknown) => String(value ?? '')
const json = <T>(value: unknown, fallback: T): T =>
  value == null ? fallback : ((typeof value === 'string' ? JSON.parse(value) : value) as T)

const projectOf = (row: Raw): MigrationProjectRow => ({
  id: reqStr(row.id),
  siteId: reqStr(row.site_id),
  sourceSystem: reqStr(row.source_system),
  sourceInstance: reqStr(row.source_instance),
  purpose: reqStr(row.purpose),
  authorizationNote: reqStr(row.authorization_note),
  createdById: str(row.created_by_id),
  status: reqStr(row.status),
  createdAt: reqStr(row.created_at),
})
const artifactOf = (row: Raw): MigrationArtifactRow => ({
  id: reqStr(row.id),
  projectId: reqStr(row.project_id),
  format: reqStr(row.format) as 'csv' | 'json',
  recordKind: reqStr(row.record_kind) as MigrationArtifactKind,
  byteSize: Number(row.byte_size ?? 0),
  rowCount: Number(row.row_count ?? 0),
  sourceChecksum: reqStr(row.source_checksum),
  headers: json<string[]>(row.headers, []),
  sourceText: reqStr(row.source_text),
  expiresAt: reqStr(row.expires_at),
  createdAt: reqStr(row.created_at),
})
const planOf = (row: Raw): MigrationPlanRow => ({
  id: reqStr(row.id),
  projectId: reqStr(row.project_id),
  version: Number(row.version ?? 0),
  artifactIds: json<string[]>(row.artifact_ids, []),
  mapping: json<Record<string, unknown>>(row.mapping, {}),
  conflictPolicy: reqStr(row.conflict_policy) as MigrationConflictPolicy,
  fingerprint: reqStr(row.fingerprint),
  dryRunReport: json<MigrationDryRunReport>(row.dry_run_report, {} as MigrationDryRunReport),
  status: reqStr(row.status) as MigrationPlanRow['status'],
  approvedById: str(row.approved_by_id),
  approvedAt: str(row.approved_at),
  createdAt: reqStr(row.created_at),
})
const runOf = (row: Raw): MigrationRunRow => ({
  id: reqStr(row.id),
  planId: reqStr(row.plan_id),
  projectId: reqStr(row.project_id),
  siteId: reqStr(row.site_id),
  status: reqStr(row.status) as MigrationRunRow['status'],
  checkpoint: json<MigrationCheckpoint>(row.checkpoint, { completedSourceIds: [], failedRows: [] }),
  counts: json<Partial<MigrationRunCounts>>(row.counts, {}),
  startedAt: str(row.started_at),
  finishedAt: str(row.finished_at),
  heartbeatAt: str(row.heartbeat_at),
  publishApprovedById: str(row.publish_approved_by_id),
  publishApprovedAt: str(row.publish_approved_at),
  publishedAt: str(row.published_at),
  createdById: str(row.created_by_id),
  createdAt: reqStr(row.created_at),
})
const linkOf = (row: Raw): MigrationLinkRow => ({
  id: reqStr(row.id),
  siteId: reqStr(row.site_id),
  sourceSystem: reqStr(row.source_system),
  sourceInstance: reqStr(row.source_instance),
  recordType: reqStr(row.record_type),
  externalId: reqStr(row.external_id),
  targetCollection: reqStr(row.target_collection),
  targetId: reqStr(row.target_id),
  sourceChecksum: reqStr(row.source_checksum),
  writtenChecksum: str(row.written_checksum),
  writtenUpdatedAt: str(row.written_updated_at),
  runId: str(row.run_id),
  updatedAt: reqStr(row.updated_at),
})

export async function createProject(
  payload: Payload,
  input: {
    siteId: string
    sourceSystem: string
    sourceInstance: string
    purpose: string
    authorizationNote: string
    createdById: string | null
  },
): Promise<MigrationProjectRow> {
  const rows = await executeDbQuery<Raw>(
    payload,
    `INSERT INTO migration_projects (site_id, source_system, source_instance, purpose, authorization_note, created_by_id)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [
      input.siteId,
      input.sourceSystem,
      input.sourceInstance,
      input.purpose,
      input.authorizationNote,
      input.createdById,
    ],
  )
  return projectOf(rows[0])
}

export async function getProject(
  payload: Payload,
  id: string,
): Promise<MigrationProjectRow | null> {
  const rows = await executeDbQuery<Raw>(
    payload,
    `SELECT * FROM migration_projects WHERE id = $1`,
    [id],
  )
  return rows[0] ? projectOf(rows[0]) : null
}

export async function createArtifact(
  payload: Payload,
  input: {
    projectId: string
    format: 'csv' | 'json'
    recordKind: MigrationArtifactKind
    byteSize: number
    rowCount: number
    sourceChecksum: string
    headers: string[]
    sourceText: string
  },
): Promise<MigrationArtifactRow> {
  const rows = await executeDbQuery<Raw>(
    payload,
    `INSERT INTO migration_artifacts (project_id, format, record_kind, byte_size, row_count, source_checksum, headers, source_text, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, now() + interval '30 days') RETURNING *`,
    [
      input.projectId,
      input.format,
      input.recordKind,
      input.byteSize,
      input.rowCount,
      input.sourceChecksum,
      JSON.stringify(input.headers),
      input.sourceText,
    ],
  )
  return artifactOf(rows[0])
}

export async function getArtifact(
  payload: Payload,
  id: string,
): Promise<MigrationArtifactRow | null> {
  const rows = await executeDbQuery<Raw>(
    payload,
    `SELECT * FROM migration_artifacts WHERE id = $1`,
    [id],
  )
  return rows[0] ? artifactOf(rows[0]) : null
}

export async function listArtifacts(
  payload: Payload,
  projectId: string,
): Promise<MigrationArtifactRow[]> {
  const rows = await executeDbQuery<Raw>(
    payload,
    `SELECT * FROM migration_artifacts WHERE project_id = $1 ORDER BY created_at ASC`,
    [projectId],
  )
  return rows.map(artifactOf)
}

export async function saveMappingProfile(
  payload: Payload,
  input: {
    siteId: string
    name: string
    sourceSystem: string
    recordKind: MigrationRecordKind
    mapping: unknown
    createdById: string | null
  },
): Promise<{ id: string }> {
  const rows = await executeDbQuery<Raw>(
    payload,
    `INSERT INTO migration_mapping_profiles (site_id, name, source_system, record_kind, mapping, created_by_id)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6)
     ON CONFLICT (site_id, name) DO UPDATE SET mapping = EXCLUDED.mapping, record_kind = EXCLUDED.record_kind
     RETURNING id`,
    [
      input.siteId,
      input.name,
      input.sourceSystem,
      input.recordKind,
      JSON.stringify(input.mapping),
      input.createdById,
    ],
  )
  return { id: reqStr(rows[0]?.id) }
}

export async function listMappingProfiles(
  payload: Payload,
  siteId: string,
): Promise<
  { id: string; name: string; sourceSystem: string; recordKind: string; mapping: unknown }[]
> {
  const rows = await executeDbQuery<Raw>(
    payload,
    `SELECT id, name, source_system, record_kind, mapping FROM migration_mapping_profiles WHERE site_id = $1 ORDER BY name ASC`,
    [siteId],
  )
  return rows.map((row) => ({
    id: reqStr(row.id),
    name: reqStr(row.name),
    sourceSystem: reqStr(row.source_system),
    recordKind: reqStr(row.record_kind),
    mapping: json<unknown>(row.mapping, null),
  }))
}

export async function createPlan(
  payload: Payload,
  input: {
    projectId: string
    artifactIds: string[]
    /** The full plan spec (datasets + normalized envelopes), stored verbatim and immutable once approved. */
    spec: unknown
    conflictPolicy: MigrationConflictPolicy
    fingerprint: string
    dryRunReport: MigrationDryRunReport
  },
): Promise<MigrationPlanRow> {
  const rows = await executeDbQuery<Raw>(
    payload,
    `INSERT INTO migration_plans (project_id, version, artifact_ids, mapping, conflict_policy, fingerprint, dry_run_report)
     SELECT $1, COALESCE(MAX(version), 0) + 1, $2::jsonb, $3::jsonb, $4, $5, $6::jsonb
     FROM migration_plans WHERE project_id = $1
     RETURNING *`,
    [
      input.projectId,
      JSON.stringify(input.artifactIds),
      JSON.stringify(input.spec),
      input.conflictPolicy,
      input.fingerprint,
      JSON.stringify(input.dryRunReport),
    ],
  )
  return planOf(rows[0])
}

export async function getPlan(payload: Payload, id: string): Promise<MigrationPlanRow | null> {
  const rows = await executeDbQuery<Raw>(payload, `SELECT * FROM migration_plans WHERE id = $1`, [
    id,
  ])
  return rows[0] ? planOf(rows[0]) : null
}

export async function listPlans(payload: Payload, projectId: string): Promise<MigrationPlanRow[]> {
  const rows = await executeDbQuery<Raw>(
    payload,
    `SELECT * FROM migration_plans WHERE project_id = $1 ORDER BY version DESC`,
    [projectId],
  )
  return rows.map(planOf)
}

/** Approval pins the plan: it becomes immutable and supersedes every other draft of the project. */
export async function approvePlan(
  payload: Payload,
  planId: string,
  approvedById: string,
): Promise<MigrationPlanRow | null> {
  const plan = await getPlan(payload, planId)
  if (!plan || plan.status !== 'draft') return null
  await executeDbQuery(
    payload,
    `UPDATE migration_plans SET status = 'superseded' WHERE project_id = $1 AND id <> $2 AND status = 'draft'`,
    [plan.projectId, planId],
  )
  const rows = await executeDbQuery<Raw>(
    payload,
    `UPDATE migration_plans SET status = 'approved', approved_by_id = $2, approved_at = now()
     WHERE id = $1 AND status = 'draft' RETURNING *`,
    [planId, approvedById],
  )
  return rows[0] ? planOf(rows[0]) : null
}

export async function createRun(
  payload: Payload,
  input: { planId: string; projectId: string; siteId: string; createdById: string | null },
): Promise<MigrationRunRow> {
  const rows = await executeDbQuery<Raw>(
    payload,
    `INSERT INTO migration_runs (plan_id, project_id, site_id, created_by_id) VALUES ($1, $2, $3, $4) RETURNING *`,
    [input.planId, input.projectId, input.siteId, input.createdById],
  )
  return runOf(rows[0])
}

export async function getRun(payload: Payload, id: string): Promise<MigrationRunRow | null> {
  const rows = await executeDbQuery<Raw>(payload, `SELECT * FROM migration_runs WHERE id = $1`, [
    id,
  ])
  return rows[0] ? runOf(rows[0]) : null
}

export async function listRuns(payload: Payload, projectId: string): Promise<MigrationRunRow[]> {
  const rows = await executeDbQuery<Raw>(
    payload,
    `SELECT * FROM migration_runs WHERE project_id = $1 ORDER BY created_at DESC`,
    [projectId],
  )
  return rows.map(runOf)
}

export async function updateRun(
  payload: Payload,
  id: string,
  patch: Partial<{
    status: MigrationRunRow['status']
    checkpoint: MigrationCheckpoint
    counts: Partial<MigrationRunCounts>
    startedAt: boolean
    finishedAt: boolean
    heartbeat: boolean
    publishApprovedById: string
    publishedAt: boolean
  }>,
): Promise<void> {
  const sets: string[] = ['updated_at = now()']
  const values: unknown[] = []
  const push = (clause: string, value: unknown) => {
    values.push(value)
    sets.push(clause.replace('?', `$${values.length}`))
  }
  if (patch.status) push('status = ?', patch.status)
  if (patch.checkpoint) push('checkpoint = ?::jsonb', JSON.stringify(patch.checkpoint))
  if (patch.counts) push('counts = ?::jsonb', JSON.stringify(patch.counts))
  if (patch.startedAt) sets.push('started_at = COALESCE(started_at, now())')
  if (patch.finishedAt) sets.push('finished_at = now()')
  if (patch.heartbeat) sets.push('heartbeat_at = now()')
  if (patch.publishApprovedById) {
    push('publish_approved_by_id = ?', patch.publishApprovedById)
    sets.push('publish_approved_at = now()')
  }
  if (patch.publishedAt) sets.push('published_at = now()')
  values.push(id)
  await executeDbQuery(
    payload,
    `UPDATE migration_runs SET ${sets.join(', ')} WHERE id = $${values.length}`,
    values,
  )
}

export type MigrationManualTaskRow = MigrationManualTask & {
  id: string
  projectId: string
  planId: string
  status: string
  createdAt: string
}

/**
 * CSI-05B manual handoff tasks (migration 20261225_130000). One row
 * per (plan, kind, title): rebuilding a plan version re-raises its
 * tasks under the new plan, and the unique key keeps a re-saved plan
 * from duplicating them. A task is an operator to-do — completing
 * one is a human attestation in the UI layer, never a provider
 * receipt.
 */
export async function createManualTasks(
  payload: Payload,
  input: { projectId: string; planId: string; tasks: readonly MigrationManualTask[] },
): Promise<void> {
  for (const task of input.tasks) {
    await executeDbQuery(
      payload,
      `INSERT INTO migration_manual_tasks (project_id, plan_id, kind, title, detail, copy)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (plan_id, kind, title) DO NOTHING`,
      [input.projectId, input.planId, task.kind, task.title, task.detail, task.copy ?? null],
    )
  }
}

export async function listManualTasks(
  payload: Payload,
  projectId: string,
): Promise<MigrationManualTaskRow[]> {
  const rows = await executeDbQuery<Raw>(
    payload,
    `SELECT * FROM migration_manual_tasks WHERE project_id = $1 ORDER BY created_at ASC`,
    [projectId],
  )
  return rows.map((row) => ({
    id: reqStr(row.id),
    projectId: reqStr(row.project_id),
    planId: reqStr(row.plan_id),
    kind: reqStr(row.kind),
    title: reqStr(row.title),
    detail: reqStr(row.detail),
    copy: str(row.copy) ?? undefined,
    status: reqStr(row.status),
    createdAt: reqStr(row.created_at),
  }))
}

/** All links for one (site, source instance) scope — the M04 idempotency view. */
export async function listLinks(
  payload: Payload,
  siteId: string,
  sourceInstance: string,
): Promise<MigrationLinkRow[]> {
  const rows = await executeDbQuery<Raw>(
    payload,
    `SELECT * FROM migration_record_links WHERE site_id = $1 AND source_instance = $2`,
    [siteId, sourceInstance],
  )
  return rows.map(linkOf)
}

export async function listLinksForRun(
  payload: Payload,
  runId: string,
): Promise<MigrationLinkRow[]> {
  const rows = await executeDbQuery<Raw>(
    payload,
    `SELECT * FROM migration_record_links WHERE run_id = $1`,
    [runId],
  )
  return rows.map(linkOf)
}
