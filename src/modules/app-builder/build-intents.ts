import { createHash, randomUUID } from 'node:crypto'
import {
  AppSpecSchema,
  BuildIntentSchema,
  ExecuteSchema,
  canonicalAppJSON,
  validateBuildIntent,
  validateExecute,
  type Attestation,
  type BuildIntent,
  type VerifiedScope,
} from './contracts'
import { AppSettingsError, type AppSettingsPool } from './settings'

type Client = Awaited<ReturnType<AppSettingsPool['connect']>>
type IntentRow = { id: string; digest: string; intent: BuildIntent }
type RunRow = {
  id: string
  intent_id: string
  site_id: string
  app_id: string
  actor_id: string
  execute_key: string
  execute_digest: string
  state: 'queued' | 'running' | 'failed' | 'cancelled' | 'succeeded'
  epoch: number
  progress: number
  worker_id: string | null
  lease_until: Date | null
  failure_code: string | null
  updated_at: Date
  source_digest: string | null
  source_bytes: number | null
  attestation: Attestation | null
}
type CurrentAuthority = (scope: VerifiedScope) => Promise<boolean>
const workerFailureCodes = [
  'unconfigured',
  'unsupported-platform',
  'invalid-input',
  'resource-limit',
  'signing-unavailable',
  'runner-failed',
] as const
type WorkerFailureCode = (typeof workerFailureCodes)[number]

const hash = (v: unknown) => createHash('sha256').update(canonicalAppJSON(v)).digest('hex')
const missing = () => new AppSettingsError('app-build:not-found', 404, 'Build unavailable.')
const conflict = () =>
  new AppSettingsError('app-build:conflict', 409, 'Review the current build before retrying.')
const unavailable = () =>
  new AppSettingsError('app-build:unconfigured', 422, 'Build runner is not configured.')
const busy = () =>
  new AppSettingsError('app-build:busy', 429, 'Build capacity is busy. Retry later.')
const invalid = () => new AppSettingsError('app-build:invalid', 422, 'Invalid build request.')
const uuid = (v: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
const scopeOf = (i: BuildIntent): VerifiedScope => ({
  siteId: i.siteId,
  appId: i.appId,
  audience: i.audience,
  origin: i.origin,
  actorId: i.actorId,
  permissionRevision: i.permissionRevision,
})
const matches = (scope: VerifiedScope, intent: BuildIntent) =>
  Object.entries(scope).every(([k, v]) => intent[k as keyof VerifiedScope] === v)
const columns =
  'id,intent_id,site_id,app_id,actor_id,execute_key,execute_digest,state,epoch,progress,worker_id,lease_until,failure_code,updated_at,source_digest,source_bytes,attestation'

/** Staged durable admission/lease boundary. The caller must supply the actual
 * canonical authorization resolver, not a client boolean. Verified success is
 * committed only by the private artifact promotion service. */
export class AppBuildIntents {
  constructor(
    private readonly pool: AppSettingsPool,
    private readonly authorize: CurrentAuthority,
    private readonly supports: (intent: BuildIntent) => boolean,
    private readonly queueLimit = 8,
  ) {
    if (!Number.isSafeInteger(queueLimit) || queueLimit < 1 || queueLimit > 64) throw invalid()
  }

  private async tx<T>(fn: (db: Client) => Promise<T>): Promise<T> {
    const db = await this.pool.connect()
    try {
      await db.query('BEGIN')
      const result = await fn(db)
      await db.query('COMMIT')
      return result
    } catch (e) {
      await db.query('ROLLBACK')
      throw e
    } finally {
      db.release()
    }
  }
  private async allowed(scope: VerifiedScope) {
    if (![scope.siteId, scope.appId, scope.actorId].every(uuid) || !(await this.authorize(scope)))
      throw missing()
  }
  private async current(db: Client, scope: VerifiedScope) {
    const { rows } = await db.query<{ spec: unknown; spec_digest: string }>(
      'SELECT r.spec,r.spec_digest FROM app_builder_apps a JOIN app_builder_revisions r ON r.site_id=a.site_id AND r.app_id=a.app_id AND r.revision=a.latest_revision WHERE a.site_id=$1 AND a.app_id=$2 AND a.audience=$3 FOR UPDATE OF a',
      [scope.siteId, scope.appId, scope.audience],
    )
    const row = rows[0]
    const spec = AppSpecSchema.safeParse(row?.spec)
    if (
      !row ||
      !spec.success ||
      spec.data.origin !== scope.origin ||
      hash(spec.data) !== row.spec_digest
    )
      throw missing()
    return { spec: spec.data, digest: row.spec_digest }
  }

  async review(scope: VerifiedScope, value: unknown) {
    const parsed = BuildIntentSchema.safeParse(value)
    if (!parsed.success) throw invalid()
    return this.tx(async (db) => {
      await this.allowed(scope)
      const current = await this.current(db, scope)
      const intent = validateBuildIntent(parsed.data, scope, current.spec, current.digest)
      if (!intent) throw conflict()
      const digest = hash(intent)
      const found = await db.query<IntentRow>(
        'SELECT id,digest,intent FROM app_builder_build_intents WHERE site_id=$1 AND app_id=$2 AND actor_id=$3 AND idempotency_key=$4',
        [scope.siteId, scope.appId, scope.actorId, intent.idempotencyKey],
      )
      if (found.rows[0]) {
        if (found.rows[0].digest !== digest) throw conflict()
        return found.rows[0]
      }
      await this.allowed(scope)
      const id = randomUUID()
      await db.query(
        'INSERT INTO app_builder_build_intents(id,site_id,app_id,revision,actor_id,idempotency_key,digest,intent) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
        [
          id,
          scope.siteId,
          scope.appId,
          intent.specRevision,
          scope.actorId,
          intent.idempotencyKey,
          digest,
          JSON.stringify(intent),
        ],
      )
      return { id, digest, intent }
    })
  }

  async execute(scope: VerifiedScope, value: unknown) {
    const parsed = ExecuteSchema.safeParse(value)
    if (!parsed.success || !uuid(parsed.data.intentId)) throw invalid()
    const input = parsed.data
    return this.tx(async (db) => {
      await this.allowed(scope)
      // One bounded admission lock for this app-builder queue. No external broker.
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('app-builder-admission-v1',0))")
      const current = await this.current(db, scope)
      const found = await db.query<IntentRow>(
        'SELECT id,digest,intent FROM app_builder_build_intents WHERE id=$1 AND site_id=$2 AND app_id=$3 AND actor_id=$4',
        [input.intentId, scope.siteId, scope.appId, scope.actorId],
      )
      const row = found.rows[0]
      if (!row) throw missing()
      if (
        hash(row.intent) !== row.digest ||
        !validateExecute(input, scope, row.intent, row.id, row.digest) ||
        !validateBuildIntent(row.intent, scope, current.spec, current.digest)
      )
        throw conflict()
      if (!this.supports(row.intent)) throw unavailable()
      const digest = hash(input)
      const prior = await db.query<RunRow>(
        `SELECT ${columns} FROM app_builder_build_runs WHERE site_id=$1 AND app_id=$2 AND actor_id=$3 AND (execute_key=$4 OR intent_id=$5)`,
        [scope.siteId, scope.appId, scope.actorId, input.idempotencyKey, row.id],
      )
      if (prior.rows.length) {
        if (prior.rows.length !== 1 || prior.rows[0].execute_digest !== digest) throw conflict()
        return prior.rows[0]
      }
      const counts = await db.query<{ total: number; site: number }>(
        "SELECT count(*)::int AS total,count(*) FILTER (WHERE site_id=$1)::int AS site FROM app_builder_build_runs WHERE state IN ('queued','running')",
        [scope.siteId],
      )
      if (counts.rows[0].site || counts.rows[0].total >= this.queueLimit) throw busy()
      await this.allowed(scope)
      const created = await db.query<RunRow>(
        `INSERT INTO app_builder_build_runs(id,intent_id,site_id,app_id,actor_id,execute_key,execute_digest,state) VALUES($1,$2,$3,$4,$5,$6,$7,'queued') RETURNING ${columns}`,
        [
          randomUUID(),
          row.id,
          scope.siteId,
          scope.appId,
          scope.actorId,
          input.idempotencyKey,
          digest,
        ],
      )
      return created.rows[0]
    })
  }

  async executeReviewed(scope: VerifiedScope, id: string, digest: string, key: string) {
    if (!uuid(id) || !uuid(key)) throw invalid()
    await this.allowed(scope)
    const row = (
      await this.pool.query<IntentRow>(
        'SELECT id,digest,intent FROM app_builder_build_intents WHERE id=$1 AND site_id=$2 AND app_id=$3 AND actor_id=$4',
        [id, scope.siteId, scope.appId, scope.actorId],
      )
    ).rows[0]
    if (!row || !matches(scope, row.intent)) throw missing()
    if (row.digest !== digest || hash(row.intent) !== digest) throw conflict()
    return this.execute(scope, {
      protocol: row.intent.protocol,
      ...scope,
      specRevision: row.intent.specRevision,
      specDigest: row.intent.specDigest,
      correlationId: row.intent.correlationId,
      intentId: id,
      intentDigest: digest,
      idempotencyKey: key,
    })
  }

  async events(scope: VerifiedScope, id: string, after = 0) {
    if (!Number.isSafeInteger(after) || after < 0 || after > 2147483647) throw invalid()
    const status = await this.status(scope, id)
    const { rows } = await this.pool.query<{
      sequence: number
      kind: string
      state: string
      epoch: number
      progress: number
      failureCode: string | null
      sourceDigest: string | null
      sourceBytes: number | null
      createdAt: Date
    }>(
      'SELECT sequence,kind,state,epoch,progress,failure_code AS "failureCode",source_digest AS "sourceDigest",source_bytes AS "sourceBytes",created_at AS "createdAt" FROM app_builder_build_events WHERE run_id=$1 AND sequence>$2 ORDER BY sequence LIMIT 50',
      [id, after],
    )
    await this.allowed(scope)
    return { status, events: rows, nextSequence: rows.at(-1)?.sequence ?? after }
  }

  async latest(scope: VerifiedScope) {
    await this.allowed(scope)
    const row = (
      await this.pool.query<{ id: string }>(
        `SELECT r.id FROM app_builder_build_runs r JOIN app_builder_build_intents i ON i.id=r.intent_id
      JOIN app_builder_apps a ON a.site_id=r.site_id AND a.app_id=r.app_id AND a.latest_revision=i.revision
      WHERE r.site_id=$1 AND r.app_id=$2 AND r.actor_id=$3
        AND i.intent->>'audience'=$4 AND i.intent->>'origin'=$5 AND i.intent->>'permissionRevision'=$6
      ORDER BY r.updated_at DESC,r.id DESC LIMIT 1`,
        [
          scope.siteId,
          scope.appId,
          scope.actorId,
          scope.audience,
          scope.origin,
          String(scope.permissionRevision),
        ],
      )
    ).rows[0]
    return row ? this.status(scope, row.id) : null
  }

  async status(scope: VerifiedScope, id: string) {
    if (!uuid(id)) throw missing()
    await this.allowed(scope)
    const q = await this.pool.query<RunRow & { intent: BuildIntent }>(
      `SELECT r.*,i.intent FROM app_builder_build_runs r JOIN app_builder_build_intents i ON i.id=r.intent_id WHERE r.id=$1 AND r.site_id=$2 AND r.app_id=$3 AND r.actor_id=$4`,
      [id, scope.siteId, scope.appId, scope.actorId],
    )
    const row = q.rows[0]
    if (!row || !matches(scope, row.intent)) throw missing()
    await this.allowed(scope)
    return {
      id: row.id,
      state: row.state,
      progress: row.progress,
      updatedAt: row.updated_at,
      failureCode: row.failure_code,
      sourceDigest: row.source_digest,
      sourceBytes: row.source_bytes,
      attestation: row.attestation,
    }
  }

  async cancel(scope: VerifiedScope, id: string) {
    if (!uuid(id)) throw missing()
    return this.tx(async (db) => {
      await this.allowed(scope)
      const q = await db.query<RunRow & { intent: BuildIntent }>(
        'SELECT r.*,i.intent FROM app_builder_build_runs r JOIN app_builder_build_intents i ON i.id=r.intent_id WHERE r.id=$1 AND r.site_id=$2 AND r.app_id=$3 AND r.actor_id=$4 FOR UPDATE OF r',
        [id, scope.siteId, scope.appId, scope.actorId],
      )
      const row = q.rows[0]
      if (!row || !matches(scope, row.intent)) throw missing()
      if (row.state === 'cancelled') return true
      if (!['queued', 'running'].includes(row.state)) throw conflict()
      await this.allowed(scope)
      await db.query(
        "UPDATE app_builder_build_runs SET state='cancelled',epoch=epoch+1,worker_id=NULL,lease_until=NULL,updated_at=now() WHERE id=$1",
        [id],
      )
      return true
    })
  }

  async claim(workerId: string, leaseSeconds = 30, runId?: string) {
    if (
      !/^[A-Za-z0-9._:-]{1,128}$/.test(workerId) ||
      (runId !== undefined && !uuid(runId)) ||
      !Number.isSafeInteger(leaseSeconds) ||
      leaseSeconds < 1 ||
      leaseSeconds > 120
    )
      throw invalid()
    return this.tx(async (db) => {
      const q = await db.query<RunRow & { intent: BuildIntent; digest: string }>(
        "SELECT r.*,i.intent,i.digest FROM app_builder_build_runs r JOIN app_builder_build_intents i ON i.id=r.intent_id WHERE ($1::uuid IS NULL OR r.id=$1) AND (r.state='queued' OR (r.state='running' AND r.lease_until<=clock_timestamp())) ORDER BY r.updated_at,r.id FOR UPDATE OF r SKIP LOCKED LIMIT 1",
        [runId ?? null],
      )
      const row = q.rows[0]
      if (!row) return null
      const scope = scopeOf(row.intent)
      const authorized = await this.authorize(scope)
      if (!authorized || !this.supports(row.intent) || hash(row.intent) !== row.digest) {
        await db.query(
          "UPDATE app_builder_build_runs SET state='failed',failure_code=$2,epoch=epoch+1,worker_id=NULL,lease_until=NULL,updated_at=now() WHERE id=$1",
          [row.id, authorized ? 'unconfigured' : 'permission-revoked'],
        )
        return null
      }
      const current = await this.current(db, scope).catch(() => null)
      if (!current || !validateBuildIntent(row.intent, scope, current.spec, current.digest)) {
        await db.query(
          "UPDATE app_builder_build_runs SET state='failed',failure_code='invalid-input',epoch=epoch+1,worker_id=NULL,lease_until=NULL,updated_at=now() WHERE id=$1",
          [row.id],
        )
        return null
      }
      if (!(await this.authorize(scope)) || !this.supports(row.intent)) {
        await db.query(
          "UPDATE app_builder_build_runs SET state='failed',failure_code='permission-revoked',epoch=epoch+1,worker_id=NULL,lease_until=NULL,updated_at=clock_timestamp() WHERE id=$1",
          [row.id],
        )
        return null
      }
      const claimed = await db.query<RunRow>(
        `UPDATE app_builder_build_runs SET state='running',epoch=epoch+1,worker_id=$2,lease_until=clock_timestamp()+make_interval(secs => $3),updated_at=now() WHERE id=$1 RETURNING ${columns}`,
        [row.id, workerId, leaseSeconds],
      )
      return {
        ...claimed.rows[0],
        intent: row.intent,
        spec: current.spec,
        intentDigest: row.digest,
      }
    })
  }

  async progress(id: string, workerId: string, epoch: number, progress: number, leaseSeconds = 30) {
    if (
      !uuid(id) ||
      !Number.isSafeInteger(epoch) ||
      epoch < 1 ||
      !Number.isSafeInteger(progress) ||
      progress < 0 ||
      progress > 99 ||
      !Number.isSafeInteger(leaseSeconds) ||
      leaseSeconds < 1 ||
      leaseSeconds > 120
    )
      return false
    return this.tx(async (db) => {
      const q = await db.query<RunRow & { intent: BuildIntent; digest: string }>(
        "SELECT r.*,i.intent,i.digest FROM app_builder_build_runs r JOIN app_builder_build_intents i ON i.id=r.intent_id WHERE r.id=$1 AND r.state='running' AND r.worker_id=$2 AND r.epoch=$3 AND r.lease_until>clock_timestamp() FOR UPDATE OF r",
        [id, workerId, epoch],
      )
      const row = q.rows[0]
      if (!row) return false
      if (!(await this.authorize(scopeOf(row.intent)))) {
        await db.query(
          "UPDATE app_builder_build_runs SET state='failed',failure_code='permission-revoked',epoch=epoch+1,worker_id=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND lease_until>clock_timestamp()",
          [id],
        )
        return false
      }
      if (!this.supports(row.intent)) {
        await db.query(
          "UPDATE app_builder_build_runs SET state='failed',failure_code='unconfigured',epoch=epoch+1,worker_id=NULL,lease_until=NULL,updated_at=clock_timestamp() WHERE id=$1 AND lease_until>clock_timestamp()",
          [id],
        )
        return false
      }
      const scoped = scopeOf(row.intent)
      const current = await this.current(db, scoped).catch(() => null)
      if (
        !current ||
        hash(row.intent) !== row.digest ||
        !validateBuildIntent(row.intent, scoped, current.spec, current.digest)
      ) {
        await db.query(
          "UPDATE app_builder_build_runs SET state='failed',failure_code='invalid-input',epoch=epoch+1,worker_id=NULL,lease_until=NULL,updated_at=clock_timestamp() WHERE id=$1 AND worker_id=$2 AND epoch=$3 AND lease_until>clock_timestamp()",
          [id, workerId, epoch],
        )
        return false
      }
      if (progress < row.progress) return false
      const updated = await db.query(
        'UPDATE app_builder_build_runs SET progress=$4,lease_until=clock_timestamp()+make_interval(secs => $5),updated_at=now() WHERE id=$1 AND worker_id=$2 AND epoch=$3 AND lease_until>clock_timestamp()',
        [id, workerId, epoch, progress, leaseSeconds],
      )
      return updated.rowCount === 1
    })
  }
  /** Terminal worker failure is fenced exactly like progress. No free-form
   * stderr, credentials or caller-controlled failure states are persisted. */
  async fail(id: string, workerId: string, epoch: number, code: WorkerFailureCode) {
    if (
      !uuid(id) ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(workerId) ||
      !Number.isSafeInteger(epoch) ||
      epoch < 1 ||
      !workerFailureCodes.includes(code)
    )
      return false
    return this.tx(async (db) => {
      const row = (
        await db.query<RunRow & { intent: BuildIntent; digest: string }>(
          "SELECT r.*,i.intent,i.digest FROM app_builder_build_runs r JOIN app_builder_build_intents i ON i.id=r.intent_id WHERE r.id=$1 AND r.state='running' AND r.worker_id=$2 AND r.epoch=$3 AND r.lease_until>clock_timestamp() FOR UPDATE OF r",
          [id, workerId, epoch],
        )
      ).rows[0]
      if (!row) return false
      let failure: string = code
      const scope = scopeOf(row.intent)
      if (!(await this.authorize(scope))) failure = 'permission-revoked'
      else if (!this.supports(row.intent)) failure = 'unconfigured'
      else {
        const current = await this.current(db, scope).catch(() => null)
        if (
          !current ||
          hash(row.intent) !== row.digest ||
          !validateBuildIntent(row.intent, scope, current.spec, current.digest)
        )
          failure = 'invalid-input'
      }
      const result = await db.query(
        "UPDATE app_builder_build_runs SET state='failed',failure_code=$4,epoch=epoch+1,worker_id=NULL,lease_until=NULL,updated_at=clock_timestamp() WHERE id=$1 AND worker_id=$2 AND epoch=$3 AND lease_until>clock_timestamp()",
        [id, workerId, epoch, failure],
      )
      return result.rowCount === 1
    })
  }
  /** Record only the verified deterministic source preparation receipt, never
   * an installable artifact. A recovered worker must reproduce the same bytes. */
  async recordPreparedSource(
    id: string,
    workerId: string,
    epoch: number,
    digest: string,
    bytes: number,
  ) {
    if (
      !uuid(id) ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(workerId) ||
      !Number.isSafeInteger(epoch) ||
      epoch < 1 ||
      !/^[a-f0-9]{64}$/.test(digest) ||
      !Number.isSafeInteger(bytes) ||
      bytes < 1 ||
      bytes > 32 * 1024 * 1024
    )
      return false
    return this.tx(async (db) => {
      const row = (
        await db.query<RunRow & { intent: BuildIntent; digest: string }>(
          "SELECT r.*,i.intent,i.digest FROM app_builder_build_runs r JOIN app_builder_build_intents i ON i.id=r.intent_id WHERE r.id=$1 AND r.state='running' AND r.worker_id=$2 AND r.epoch=$3 AND r.lease_until>clock_timestamp() FOR UPDATE OF r",
          [id, workerId, epoch],
        )
      ).rows[0]
      if (!row) return false
      const scope = scopeOf(row.intent)
      const current = await this.current(db, scope).catch(() => null)
      if (
        !(await this.authorize(scope)) ||
        !this.supports(row.intent) ||
        !current ||
        hash(row.intent) !== row.digest ||
        !validateBuildIntent(row.intent, scope, current.spec, current.digest)
      )
        return false
      if (row.source_digest && (row.source_digest !== digest || row.source_bytes !== bytes))
        return false
      const result = await db.query(
        'UPDATE app_builder_build_runs SET source_digest=$4,source_bytes=$5,progress=GREATEST(progress,50),updated_at=clock_timestamp() WHERE id=$1 AND worker_id=$2 AND epoch=$3 AND lease_until>clock_timestamp()',
        [id, workerId, epoch, digest, bytes],
      )
      return result.rowCount === 1
    })
  }
}
