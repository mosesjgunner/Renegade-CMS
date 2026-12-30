import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, type Payload } from 'payload'
import { transactionPayload } from '../../core/transaction-payload'
import { discoverImport, previewMapping, validateImportPlan, type ImportPlan } from '../contracts'
import { migrationAdapterForProject, migrationBundleKinds } from './adapters'
import {
  MIGRATION_DESTINATION_COLLECTION,
  MIGRATION_KIND_ORDER,
  migrationChecksum,
  migrationIdempotencyKey,
  type MigrationAdapterConversion,
  type MigrationConflictPolicy,
  type MigrationEnvelope,
  type MigrationFieldMapping,
  type MigrationManualTask,
  type MigrationRecordKind,
} from './contracts'
import { CUTOVER_MANUAL_TASKS } from './cutover'
import { buildDryRunReport, normalizeRows, type TargetProbe } from './normalize'
import { inspectMigrationUpload, MigrationInputError } from './parse'
import * as ledger from './store'
import { updateMigrationRecord, writeMigrationRecord, type WriterContext } from './writers'
import { queueJobGuarded } from '../../operations/job-admission'

/**
 * CSI-05A migration service — the Migration Center's engine room.
 *
 * Lifecycle: project -> artifact(s) -> plan (dry-run, zero canonical
 * writes, M02) -> pinned approval (fingerprint revalidated against
 * live target state, the CE-05 expectPreflight pattern) -> run
 * (bounded batches inside one transaction each, durable checkpoint
 * after every batch, M05) -> optional publish approval (separate
 * recorded decision; import alone never publishes).
 *
 * Idempotency (M04): the migration_record_links ledger is the single
 * source of truth. A record whose link exists with the same source
 * checksum is skipped; with a different checksum the plan's conflict
 * policy decides — and 'update' still refuses when the target was
 * locally edited after import (current field fingerprint differs
 * from the link's written baseline).
 */

export type MigrationPlanSpec = {
  datasets: {
    artifactId: string
    kind: MigrationRecordKind
    mappings: MigrationFieldMapping[]
  }[]
  envelopes: MigrationEnvelope[]
}

const kindRank = (kind: string) =>
  MIGRATION_KIND_ORDER.indexOf(kind as MigrationRecordKind) < 0
    ? MIGRATION_KIND_ORDER.length
    : MIGRATION_KIND_ORDER.indexOf(kind as MigrationRecordKind)

const keyOf = (siteId: string, envelope: MigrationEnvelope) =>
  migrationIdempotencyKey({
    siteId,
    sourceInstance: envelope.sourceInstance,
    recordType: envelope.recordType,
    externalId: envelope.externalId,
  })

const slugOf = (envelope: MigrationEnvelope): string | null => {
  if (envelope.recordType === 'post' || envelope.recordType === 'topic') {
    const slug = envelope.fields.slug
    if (typeof slug === 'string') return slug
    if (envelope.recordType === 'topic' && typeof envelope.fields.title === 'string') return null // topic paths derive from the forum slug at write time; probed via canonical path below
  }
  return null
}

async function probeTargets(
  payload: Payload,
  siteId: string,
  sourceInstance: string,
  envelopes: readonly MigrationEnvelope[],
): Promise<TargetProbe> {
  const links = await ledger.listLinks(payload, siteId, sourceInstance)
  const existingLinks = new Map<string, string>()
  const linkKeys = new Set<string>()
  for (const link of links) {
    const key = migrationIdempotencyKey({
      siteId,
      sourceInstance: link.sourceInstance,
      recordType: link.recordType,
      externalId: link.externalId,
    })
    existingLinks.set(key, link.sourceChecksum)
    linkKeys.add(`${link.targetCollection}/${link.targetId}`)
  }
  const foreignSlugCollisions = new Set<string>()
  const postSlugs = envelopes
    .filter((envelope) => envelope.recordType === 'post')
    .map((envelope) => envelope.fields.slug)
    .filter((slug): slug is string => typeof slug === 'string')
  if (postSlugs.length) {
    const found = await payload.find({
      collection: 'content',
      where: {
        and: [{ site: { equals: siteId } }, { slug: { in: postSlugs } }],
      },
      limit: 500,
      depth: 0,
      overrideAccess: true,
    })
    for (const doc of found.docs)
      if (!linkKeys.has(`content/${String(doc.id)}`))
        foreignSlugCollisions.add(`post:${String((doc as { slug?: unknown }).slug)}`)
  }
  const targetFingerprint = migrationChecksum({
    links: [...existingLinks.entries()].sort(),
    foreign: [...foreignSlugCollisions].sort(),
  })
  return {
    existingLinks,
    existingLinkRecords: links.map((link) => ({
      recordType: link.recordType,
      externalId: link.externalId,
    })),
    foreignSlugCollisions,
    targetFingerprint,
  }
}

export async function buildMigrationPlan(
  payload: Payload,
  input: {
    projectId: string
    datasets: {
      artifactId: string
      mappings: MigrationFieldMapping[]
      /** Per-kind mappings for adapter bundle artifacts (CSI-05B); adapter defaults apply otherwise. */
      mappingsByKind?: Partial<Record<MigrationRecordKind, MigrationFieldMapping[]>>
    }[]
    conflictPolicy: MigrationConflictPolicy
  },
): Promise<ledger.MigrationPlanRow> {
  const project = await ledger.getProject(payload, input.projectId)
  if (!project) throw new MigrationInputError('Migration project not found.')
  const artifacts = await ledger.listArtifacts(payload, input.projectId)
  const byId = new Map(artifacts.map((artifact) => [artifact.id, artifact]))
  // CSI-05B: the project's registered adapter pre-converts supplied
  // material into generic datasets BEFORE the intake gate; the gate
  // (normalize -> dry run -> approval -> writers) is unchanged and
  // no adapter bypasses it. Unregistered/free-text source systems
  // keep the 05A generic behavior with their sourceSystem untouched.
  const { adapter, sourceSystem } = migrationAdapterForProject(project.sourceSystem)

  // Author display names resolve across the plan's own datasets:
  // a member row is attribution evidence for posts/topics, never an
  // account (CSI-05 §5).
  const authorNames = new Map<string, string>()
  const normalized: {
    artifactId: string
    kind: MigrationRecordKind
    mappings: MigrationFieldMapping[]
  }[] = []
  const allEnvelopes: MigrationEnvelope[] = []
  const allInvalid: ReturnType<typeof normalizeRows>['invalid'] = []
  const allDuplicates: ReturnType<typeof normalizeRows>['duplicates'] = []
  const allUnmapped = new Set<string>()
  const allManualTasks: MigrationManualTask[] = []
  const conversionWarnings: string[] = []

  type ConvertedInput = {
    artifactId: string
    kind: MigrationRecordKind
    rows: readonly Record<string, unknown>[]
    mappings: MigrationFieldMapping[]
    conversion: MigrationAdapterConversion
  }
  const convertedInputs: ConvertedInput[] = []
  for (const dataset of input.datasets) {
    const artifact = byId.get(dataset.artifactId)
    if (!artifact)
      throw new MigrationInputError('A selected artifact does not belong to this project.')
    const isBundle = (adapter.bundleKinds as readonly string[]).includes(artifact.recordKind)
    if (!isBundle && (migrationBundleKinds() as readonly string[]).includes(artifact.recordKind))
      throw new MigrationInputError(
        `Artifact kind "${artifact.recordKind}" belongs to a different adapter than this project's source (${adapter.key}). Create the project with the matching source system so its bundle is converted by the right adapter.`,
      )
    // The hostile-input text gate ran at upload; the generic path
    // re-inspects the stored text here so rows materialize under the
    // same ceilings the upload enforced. Bundle artifacts skip row
    // inspection — the adapter's pre-conversion parses the bundle
    // under the shared JSON shape bounds instead.
    const conversion = isBundle
      ? adapter.preConvert({
          format: artifact.format,
          recordKind: artifact.recordKind,
          rows: [],
          sourceText: artifact.sourceText,
        })
      : adapter.preConvert({
          format: artifact.format,
          recordKind: artifact.recordKind,
          rows: inspectMigrationUpload({
            filename: `artifact.${artifact.format}`,
            bytes: new TextEncoder().encode(artifact.sourceText),
          }).rows,
          sourceText: artifact.sourceText,
        })
    allInvalid.push(...conversion.rejected, ...conversion.unresolved)
    allDuplicates.push(...conversion.duplicates)
    allManualTasks.push(...conversion.manualTasks)
    conversionWarnings.push(...conversion.warnings)
    // Adapter-supplied attribution evidence; the plan's own member
    // datasets (applied after this loop) take precedence.
    for (const [id, name] of Object.entries(conversion.authorNames ?? {}))
      if (!authorNames.has(id)) authorNames.set(id, name)
    for (const converted of conversion.datasets) {
      const mappings =
        !isBundle && dataset.mappings.length
          ? dataset.mappings
          : (dataset.mappingsByKind?.[converted.kind] ??
            adapter.defaultMappings[converted.kind] ??
            dataset.mappings)
      if (!mappings.length)
        throw new MigrationInputError(
          `No mapping is available for ${converted.kind} records from this source. Map the columns (or supply a source whose adapter ships a default mapping) before building a plan.`,
        )
      convertedInputs.push({
        artifactId: artifact.id,
        kind: converted.kind,
        rows: converted.rows,
        mappings: [...mappings],
        conversion,
      })
    }
  }

  for (const convertedInput of convertedInputs) {
    if (convertedInput.kind !== 'member') continue
    const idField = convertedInput.mappings.find(
      (mapping) => mapping.target === 'externalId',
    )?.source
    const nameField = convertedInput.mappings.find(
      (mapping) => mapping.target === 'displayName',
    )?.source
    for (const row of convertedInput.rows) {
      const id = idField ? row[idField] : undefined
      const name = nameField ? row[nameField] : undefined
      if (typeof id === 'string' && typeof name === 'string') authorNames.set(id, name)
    }
  }

  for (const convertedInput of convertedInputs) {
    const result = normalizeRows({
      kind: convertedInput.kind,
      rows: convertedInput.rows,
      mappings: convertedInput.mappings,
      sourceSystem,
      sourceInstance: project.sourceInstance,
      authorNames,
    })
    // Adapter-determined access class / rights (e.g. the Facebook
    // group visibility cap) refine the envelope after normalization.
    for (const envelope of result.envelopes) {
      const accessClass = convertedInput.conversion.accessClassByExternalId?.[envelope.externalId]
      if (accessClass) envelope.accessClass = accessClass
      const rights = convertedInput.conversion.rightsByExternalId?.[envelope.externalId]
      if (rights) envelope.rights = rights
    }
    normalized.push({
      artifactId: convertedInput.artifactId,
      kind: convertedInput.kind,
      mappings: convertedInput.mappings,
    })
    allEnvelopes.push(...result.envelopes)
    allInvalid.push(...result.invalid)
    allDuplicates.push(...result.duplicates)
    for (const field of result.unmappedFields) allUnmapped.add(field)
    // Cross-check with the existing framework: the same rows, seen as
    // framework SourceRecords, must pass the framework's own plan
    // validation (no marketing enrollment, no financial finalization,
    // review flags surfaced — member datasets always require the
    // explicit reviewed run our approval step provides). The
    // framework key is the adapter's registered key, a parameter —
    // never a hard-coded constant (CSI-05B).
    const discovery = discoverImport(
      adapter.frameworkKey,
      result.envelopes.map((envelope) => ({
        sourceId: envelope.externalId,
        kind: envelope.recordType,
        payload: envelope.fields,
      })),
    )
    const mappingPreview = previewMapping({
      adapter: adapter.frameworkKey,
      records: discovery.records,
      mappings: convertedInput.mappings.map((mapping) => ({
        source: mapping.source,
        target: mapping.target,
        transform:
          mapping.transform === 'consent' ||
          mapping.transform === 'email' ||
          mapping.transform === 'list'
            ? 'copy'
            : mapping.transform === 'number' || mapping.transform === 'boolean'
              ? 'copy'
              : mapping.transform,
      })),
      identityReviewRequired: convertedInput.kind === 'member',
      consentReviewRequired:
        convertedInput.kind === 'member' || convertedInput.kind === 'suppression',
      financialReviewRequired: false,
    })
    const frameworkPlan: ImportPlan = {
      runId: `migration:${adapter.key}:${project.id}:${convertedInput.artifactId}:${convertedInput.kind}`,
      adapter: adapter.frameworkKey,
      discovery,
      mapping: mappingPreview,
      dryRun: true,
      allowMarketingEnrollment: false,
      allowFinancialFinalization: false,
      rollbackBoundary: 'created-by-run-only',
    }
    const frameworkErrors = validateImportPlan(frameworkPlan)
    if (frameworkErrors.length)
      throw new MigrationInputError(frameworkErrors.map((error) => error.message).join(' '))
  }
  allEnvelopes.sort((a, b) => kindRank(a.recordType) - kindRank(b.recordType))
  const probe = await probeTargets(payload, project.siteId, project.sourceInstance, allEnvelopes)
  const baseReport = buildDryRunReport({
    envelopes: allEnvelopes,
    invalid: allInvalid,
    duplicates: allDuplicates,
    unmappedFields: [...allUnmapped],
    conflictPolicy: input.conflictPolicy,
    probe,
    keyOf: (envelope) => keyOf(project.siteId, envelope),
    slugOf,
  })
  // Adapter conversion warnings (non-portable fields, ignored bundle
  // sections) ride the report's unsupported list so the operator
  // approves with them in view; manual handoff tasks are named in
  // the report and persisted on the plan below.
  // CSI-05G delta labeling: a plan on a project with a prior
  // completed run is a delta sync. The ledger-based classification in
  // the base report already marks plans built over existing links;
  // a prior completed run settles the label even if a fresh export
  // happens to cover every ledger record.
  const priorRuns = await ledger.listRuns(payload, project.id)
  const hasPriorCompletedRun = priorRuns.some((run) => run.status === 'completed')
  const isDeltaSync = hasPriorCompletedRun || (baseReport.delta?.isDelta ?? false)
  const report = {
    ...baseReport,
    delta: baseReport.delta ? { ...baseReport.delta, isDelta: isDeltaSync } : undefined,
    unsupported: [
      ...baseReport.unsupported,
      ...conversionWarnings.map((warning) => ({
        code: 'migration.adapter_warning',
        externalId: null,
        message: warning,
      })),
    ],
    adapterKey: sourceSystem,
    manualTasks: allManualTasks,
  }
  const spec: MigrationPlanSpec = { datasets: normalized, envelopes: allEnvelopes }
  const plan = await ledger.createPlan(payload, {
    projectId: project.id,
    artifactIds: input.datasets.map((dataset) => dataset.artifactId),
    spec,
    conflictPolicy: input.conflictPolicy,
    fingerprint: report.fingerprint,
    dryRunReport: report,
  })
  if (allManualTasks.length)
    await ledger.createManualTasks(payload, {
      projectId: project.id,
      planId: plan.id,
      tasks: allManualTasks,
    })
  // CSI-05G cutover checklist surface: a delta plan is the plan a
  // cutover is prepared from, so the §3 cutover checklist and the §4
  // reversal procedure are persisted for it as manual tasks (05B's
  // rows-with-status mechanism, listed per plan in the Migration
  // Center project view). First-import plans carry no cutover tasks.
  // The report's adapter manualTasks list is unchanged — the
  // checklist is a separate persisted surface, not adapter output.
  if (isDeltaSync)
    await ledger.createManualTasks(payload, {
      projectId: project.id,
      planId: plan.id,
      tasks: CUTOVER_MANUAL_TASKS,
    })
  return plan
}

export async function approveMigrationPlan(
  payload: Payload,
  planId: string,
  actorId: string,
): Promise<ledger.MigrationPlanRow> {
  const plan = await ledger.getPlan(payload, planId)
  if (!plan) throw new MigrationInputError('Migration plan not found.')
  if (plan.status !== 'draft') throw new MigrationInputError('Only a draft plan can be approved.')
  const project = await ledger.getProject(payload, plan.projectId)
  if (!project) throw new MigrationInputError('Migration project not found.')
  const spec = plan.mapping as unknown as MigrationPlanSpec
  // A stale plan never executes: re-probe the target and refuse when
  // the state the operator decided from has changed (CE-05 pattern).
  const probe = await probeTargets(payload, project.siteId, project.sourceInstance, spec.envelopes)
  const report = buildDryRunReport({
    envelopes: spec.envelopes,
    invalid: plan.dryRunReport.invalid,
    duplicates: plan.dryRunReport.duplicates,
    unmappedFields: [],
    conflictPolicy: plan.conflictPolicy,
    probe,
    keyOf: (envelope) => keyOf(project.siteId, envelope),
    slugOf,
  })
  if (report.fingerprint !== plan.fingerprint)
    throw new MigrationInputError(
      'Plan is stale: the destination changed since the dry run. Build a new plan version from a fresh dry run.',
    )
  const approved = await ledger.approvePlan(payload, planId, actorId)
  if (!approved) throw new MigrationInputError('Plan approval failed; it may already be decided.')
  return approved
}

export async function startMigrationRun(
  payload: Payload,
  planId: string,
  actorId: string | null,
): Promise<ledger.MigrationRunRow> {
  const plan = await ledger.getPlan(payload, planId)
  if (!plan) throw new MigrationInputError('Migration plan not found.')
  if (plan.status !== 'approved')
    throw new MigrationInputError('Only an approved plan can run. Approve the pinned plan first.')
  const project = await ledger.getProject(payload, plan.projectId)
  if (!project) throw new MigrationInputError('Migration project not found.')
  const run = await ledger.createRun(payload, {
    planId,
    projectId: project.id,
    siteId: project.siteId,
    createdById: actorId,
  })
  await queueJobGuarded(payload, {
    task: 'migration-import-run',
    input: { runId: run.id },
    queue: 'operations',
  })
  return run
}

export const MIGRATION_BATCH_SIZE = 50

export async function executeMigrationRunBatch(
  payload: Payload,
  runId: string,
  batchSize: number = MIGRATION_BATCH_SIZE,
): Promise<ledger.MigrationRunRow> {
  let run = await ledger.getRun(payload, runId)
  if (!run) throw new MigrationInputError('Migration run not found.')
  if (run.status !== 'queued' && run.status !== 'running') return run
  const plan = await ledger.getPlan(payload, run.planId)
  if (!plan) throw new MigrationInputError('Migration plan not found.')
  const project = await ledger.getProject(payload, run.projectId)
  if (!project) throw new MigrationInputError('Migration project not found.')
  const spec = plan.mapping as unknown as MigrationPlanSpec
  const envelopes = [...spec.envelopes].sort(
    (a, b) => kindRank(a.recordType) - kindRank(b.recordType),
  )

  await ledger.updateRun(payload, runId, { status: 'running', startedAt: true, heartbeat: true })
  run = (await ledger.getRun(payload, runId))!

  const links = await ledger.listLinks(payload, run.siteId, project.sourceInstance)
  const linkMap = new Map<string, ledger.MigrationLinkRow>()
  for (const link of links)
    linkMap.set(
      migrationIdempotencyKey({
        siteId: run.siteId,
        sourceInstance: link.sourceInstance,
        recordType: link.recordType,
        externalId: link.externalId,
      }),
      link,
    )

  const completed = new Set(run.checkpoint.completedSourceIds)
  const failedRows = [...run.checkpoint.failedRows]
  const counts = {
    created: run.counts.created ?? 0,
    updated: run.counts.updated ?? 0,
    skipped: run.counts.skipped ?? 0,
    conflicts: run.counts.conflicts ?? 0,
    failed: run.counts.failed ?? 0,
    total: envelopes.length,
  }
  const pending = envelopes.filter((envelope) => !completed.has(keyOf(run.siteId, envelope)))
  const batch = pending.slice(0, batchSize)
  if (!batch.length) {
    await ledger.updateRun(payload, runId, {
      status: 'completed',
      finishedAt: true,
      counts,
      checkpoint: { completedSourceIds: [...completed].sort(), failedRows },
    })
    return (await ledger.getRun(payload, runId))!
  }

  // Writer provenance carries the adapter's register key when the
  // project names a registered adapter (CSI-05B); free-text source
  // systems keep their recorded value (05A behavior).
  const { sourceSystem: runSourceSystem } = migrationAdapterForProject(project.sourceSystem)

  // Server-side write context, deliberately WITHOUT a request user:
  // the legacy pipeline writes the same way, and two canonical hooks
  // key off req.user — the contacts timeline guard resolves the site
  // from the request Host (a worker has none) and a user-bearing
  // failed create tears down the batch transaction session the
  // editorial hierarchy guard depends on. Authorization for the run
  // was established by the operator's grant check when the run was
  // started (route layer); the writers run with overrideAccess under
  // that recorded authority, exactly like PayloadLegacyMigrationStore.
  const req = await createLocalReq({}, payload)
  const transactionId = await payload.db.beginTransaction()
  if (transactionId == null) throw new Error('Migration runs require transactional storage.')
  req.transactionID = transactionId
  let progressed = 0
  try {
    const adapter = payload.db as unknown as {
      sessions: Record<string, { db: { execute(statement: unknown): Promise<unknown> } }>
    }
    const session = adapter.sessions[transactionId]
    // Serialize runs for one (site, source instance) scope: concurrent
    // replays cannot double-write the same record (M04).
    await session.db.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${'migration:' + run.siteId + ':' + project.sourceInstance}, 0))`,
    )
    const db = transactionPayload(payload, req)
    const ctx: WriterContext = {
      siteId: run.siteId,
      sourceSystem: runSourceSystem,
      sourceInstance: project.sourceInstance,
      runId,
      links: linkMap,
    }
    const insertLink = async (
      envelope: MigrationEnvelope,
      targetCollection: string,
      targetId: string,
      writtenChecksum: string,
      targetUpdatedAt: string,
    ) => {
      await session.db.execute(sql`
        INSERT INTO migration_record_links (site_id, source_system, source_instance, record_type, external_id, target_collection, target_id, source_checksum, written_checksum, written_updated_at, run_id)
        VALUES (${run.siteId}, ${runSourceSystem}, ${project.sourceInstance}, ${envelope.recordType}, ${envelope.externalId}, ${targetCollection}, ${targetId}, ${envelope.sourceChecksum}, ${writtenChecksum}, ${targetUpdatedAt || null}::timestamptz, ${runId})
        ON CONFLICT (site_id, source_instance, record_type, external_id)
        DO UPDATE SET target_collection = EXCLUDED.target_collection, target_id = EXCLUDED.target_id,
          source_checksum = EXCLUDED.source_checksum, written_checksum = EXCLUDED.written_checksum,
          written_updated_at = EXCLUDED.written_updated_at,
          run_id = EXCLUDED.run_id, updated_at = now()
      `)
      linkMap.set(keyOf(run.siteId, envelope), {
        id: '',
        siteId: run.siteId,
        sourceSystem: runSourceSystem,
        sourceInstance: project.sourceInstance,
        recordType: envelope.recordType,
        externalId: envelope.externalId,
        targetCollection,
        targetId,
        sourceChecksum: envelope.sourceChecksum,
        writtenChecksum,
        writtenUpdatedAt: targetUpdatedAt || null,
        runId,
        updatedAt: new Date().toISOString(),
      })
    }

    for (const envelope of batch) {
      const key = keyOf(run.siteId, envelope)
      const link = linkMap.get(key)
      if (link && link.sourceChecksum === envelope.sourceChecksum) {
        counts.skipped++
        completed.add(key)
        progressed++
        continue
      }
      if (link && link.sourceChecksum !== envelope.sourceChecksum) {
        if (plan.conflictPolicy === 'update') {
          // Local-edit guard lives in the writer: it fingerprints the
          // target's current engine-owned fields against the link's
          // written baseline — a locally edited record comes back as
          // a conflict instead of an overwrite.
          const outcome = await updateMigrationRecord(db as unknown as Payload, ctx, envelope, link)
          if (outcome.outcome === 'updated') {
            counts.updated++
            await insertLink(
              envelope,
              link.targetCollection,
              outcome.targetId,
              outcome.writtenChecksum,
              outcome.targetUpdatedAt,
            )
            completed.add(key)
            progressed++
          } else if (outcome.outcome === 'conflict') {
            counts.conflicts++
            failedRows.push({ sourceId: key, message: `conflict: ${outcome.message}` })
            completed.add(key)
            progressed++
          } else {
            counts.failed++
            failedRows.push({
              sourceId: key,
              message: outcome.outcome === 'failed' ? outcome.message : 'Update failed.',
            })
          }
          continue
        }
        // skip / copy / manual-review: never overwrite. 'copy' is
        // realized for slug-bearing kinds by the writer's own
        // collision refusal surfacing as a conflict in this slice;
        // the record is decided, not silently duplicated.
        counts.conflicts++
        failedRows.push({
          sourceId: key,
          message: `conflict: already imported from different source content; policy "${plan.conflictPolicy}" leaves the existing record untouched.`,
        })
        completed.add(key)
        progressed++
        continue
      }
      const outcome = await writeMigrationRecord(db as unknown as Payload, ctx, envelope)
      if (outcome.outcome === 'created' || outcome.outcome === 'updated') {
        counts[outcome.outcome]++
        await insertLink(
          envelope,
          MIGRATION_DESTINATION_COLLECTION[envelope.recordType],
          outcome.targetId,
          outcome.writtenChecksum,
          outcome.targetUpdatedAt,
        )
        completed.add(key)
        progressed++
      } else if (outcome.outcome === 'conflict') {
        counts.conflicts++
        failedRows.push({ sourceId: key, message: `conflict: ${outcome.message}` })
        completed.add(key)
        progressed++
      } else {
        counts.failed++
        failedRows.push({
          sourceId: key,
          message: outcome.outcome === 'failed' ? outcome.message : 'Destination write failed.',
        })
      }
    }
    await payload.db.commitTransaction(transactionId)
  } catch (error) {
    await payload.db.rollbackTransaction(transactionId).catch(() => undefined)
    throw error
  }

  const remaining = envelopes.filter((envelope) => !completed.has(keyOf(run.siteId, envelope)))
  const fresh = await ledger.getRun(payload, runId)
  const statusNow = fresh?.status ?? 'running'
  if (statusNow === 'paused' || statusNow === 'cancelled') {
    await ledger.updateRun(payload, runId, {
      counts,
      checkpoint: { completedSourceIds: [...completed].sort(), failedRows },
      heartbeat: true,
    })
    return (await ledger.getRun(payload, runId))!
  }
  if (!remaining.length) {
    await ledger.updateRun(payload, runId, {
      status: 'completed',
      finishedAt: true,
      counts,
      checkpoint: { completedSourceIds: [...completed].sort(), failedRows },
    })
  } else if (progressed === 0) {
    await ledger.updateRun(payload, runId, {
      status: 'failed',
      finishedAt: true,
      counts,
      checkpoint: { completedSourceIds: [...completed].sort(), failedRows },
    })
  } else {
    await ledger.updateRun(payload, runId, {
      counts,
      checkpoint: { completedSourceIds: [...completed].sort(), failedRows },
      heartbeat: true,
    })
  }
  return (await ledger.getRun(payload, runId))!
}

export async function setMigrationRunControl(
  payload: Payload,
  runId: string,
  action: 'pause' | 'resume' | 'cancel',
): Promise<ledger.MigrationRunRow> {
  const run = await ledger.getRun(payload, runId)
  if (!run) throw new MigrationInputError('Migration run not found.')
  if (action === 'pause') {
    if (run.status !== 'running' && run.status !== 'queued')
      throw new MigrationInputError(`A ${run.status} run cannot be paused.`)
    await ledger.updateRun(payload, runId, { status: 'paused' })
  } else if (action === 'cancel') {
    if (run.status === 'completed')
      throw new MigrationInputError('A completed run cannot be cancelled.')
    await ledger.updateRun(payload, runId, { status: 'cancelled', finishedAt: true })
  } else {
    if (run.status !== 'paused')
      throw new MigrationInputError(`A ${run.status} run cannot be resumed.`)
    await ledger.updateRun(payload, runId, { status: 'running' })
    await queueJobGuarded(payload, {
      task: 'migration-import-run',
      input: { runId },
      queue: 'operations',
    })
  }
  return (await ledger.getRun(payload, runId))!
}

/**
 * Publish approval + publish: a separate recorded operator decision
 * from the import approval. Flips only records this run wrote, from
 * their staged state to the visibility the plan recorded.
 */
export async function publishMigrationRun(
  payload: Payload,
  runId: string,
  actorId: string,
): Promise<ledger.MigrationRunRow> {
  const run = await ledger.getRun(payload, runId)
  if (!run) throw new MigrationInputError('Migration run not found.')
  if (run.status !== 'completed')
    throw new MigrationInputError('Only a completed run can be published.')
  if (run.publishedAt) throw new MigrationInputError('This run is already published.')
  const plan = await ledger.getPlan(payload, run.planId)
  if (!plan) throw new MigrationInputError('Migration plan not found.')
  const spec = plan.mapping as unknown as MigrationPlanSpec
  const byKey = new Map(spec.envelopes.map((envelope) => [keyOf(run.siteId, envelope), envelope]))
  await ledger.updateRun(payload, runId, { publishApprovedById: actorId })
  const links = await ledger.listLinksForRun(payload, runId)
  for (const link of links) {
    const envelope = byKey.get(
      migrationIdempotencyKey({
        siteId: run.siteId,
        sourceInstance: link.sourceInstance,
        recordType: link.recordType,
        externalId: link.externalId,
      }),
    )
    if (!envelope) continue
    if (link.targetCollection === 'content') {
      await payload.update({
        collection: 'content',
        id: link.targetId,
        overrideAccess: true,
        data: { status: 'published' } as never,
      })
    } else if (link.targetCollection === 'discussions') {
      await payload.update({
        collection: 'discussions',
        id: link.targetId,
        overrideAccess: true,
        data: {
          moderationState: 'clear',
          visibility:
            envelope.accessClass === 'public'
              ? 'public'
              : envelope.accessClass === 'members'
                ? 'members'
                : 'private',
        } as never,
      })
    }
  }
  await ledger.updateRun(payload, runId, { publishedAt: true })
  return (await ledger.getRun(payload, runId))!
}
