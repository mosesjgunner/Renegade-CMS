import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { localMediaStorage, type MediaStorage } from '../media/storage'
import type { AppConfig } from '../core/config'
import {
  AppSpecSchema,
  canonicalAppJSON,
  matchAttestation,
  validateBuildIntent,
  type AppSpec,
  type Attestation,
  type BuildIntent,
  type VerifiedScope,
} from './contracts'
import { AppSettingsError, type AppSettingsPool } from './settings'

type Client = Awaited<ReturnType<AppSettingsPool['connect']>>
type Run = {
  id: string
  state: string
  epoch: number
  worker_id: string | null
  lease_until: Date | null
  source_digest: string | null
  intent: BuildIntent
  digest: string
  attestation: Attestation | null
}
type Artifact = {
  id: string
  run_id: string
  site_id: string
  app_id: string
  epoch: number
  worker_id: string
  format: 'apk' | 'aab'
  digest: string
  byte_count: number
  storage_key: string
  attestation: Attestation
  state: 'staging' | 'ready' | 'discarded' | 'purged'
}
const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')
const hash = (v: unknown) => sha(canonicalAppJSON(v))
const uuid = (v: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
const tokenPattern = /^[A-Za-z0-9_-]{43}$/
const notFound = () =>
  new AppSettingsError('app-artifact:not-found', 404, 'Build artifact unavailable.')
const conflict = () =>
  new AppSettingsError(
    'app-artifact:conflict',
    409,
    'Build artifact changed or is already being prepared.',
  )
const busy = () =>
  new AppSettingsError('app-artifact:quota', 429, 'Private build artifact capacity is full.')
const scopeOf = (i: BuildIntent): VerifiedScope => ({
  siteId: i.siteId,
  appId: i.appId,
  audience: i.audience,
  origin: i.origin,
  actorId: i.actorId,
  permissionRevision: i.permissionRevision,
})
const matches = (scope: VerifiedScope, i: BuildIntent) =>
  Object.entries(scope).every(([k, v]) => i[k as keyof VerifiedScope] === v)
const mime = (format: Artifact['format']) =>
  format === 'apk' ? 'application/vnd.android.package-archive' : 'application/octet-stream'
export const MAX_BUILD_ARTIFACT_BYTES = 64 * 1024 * 1024
type BuildArtifactStorage = MediaStorage & {
  open(key: string, start: number, end: number): Promise<ReadableStream<Uint8Array> | null>
}
const storageKey = (a: Pick<Artifact, 'site_id' | 'app_id' | 'run_id' | 'epoch' | 'id'>) =>
  ['app-build-private', a.site_id, a.app_id, a.run_id, String(a.epoch), a.id].join('/')
const validKey = (a: Artifact) =>
  [a.site_id, a.app_id, a.run_id, a.id].every(uuid) &&
  Number.isSafeInteger(a.epoch) &&
  a.epoch > 0 &&
  a.storage_key === storageKey(a)
/** Keep executable artifacts on the installation's private media volume (included in
 * local backup), never in a potentially public S3 media bucket. Dedicated private
 * remote storage is a separate deployment acceptance gate. */
export function privateBuildArtifactStorage(config: AppConfig): BuildArtifactStorage {
  const parent = join(config.storage.mediaDir, '.renegade'),
    root = join(parent, 'app-build-artifacts')
  const storage = localMediaStorage(root)
  async function privateRoot() {
    await mkdir(parent, { recursive: true })
    const p = await lstat(parent)
    if (!p.isDirectory() || p.isSymbolicLink()) throw notFound()
    await mkdir(root, { recursive: true, mode: 0o700 })
    const info = await lstat(root)
    if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077) !== 0) throw notFound()
  }
  return {
    ...storage,
    async put(key, bytes, mimeType) {
      await privateRoot()
      await storage.put(key, bytes, mimeType)
    },
    async get(key) {
      await privateRoot()
      return storage.get(key)
    },
    async open(key, start, end) {
      await privateRoot()
      return storage.open(key, start, end)
    },
    async remove(key) {
      await privateRoot()
      await storage.remove(key)
    },
  }
}
const SITE_QUOTA = 128 * 1024 * 1024
const INSTALLATION_QUOTA = 512 * 1024 * 1024
/** Only the trusted, configured isolated executor/verifier can provide this port.
 * It validates actual bytes, the immutable spec and the reviewed signer; this is
 * never populated by an HTTP body, process environment boolean or untrusted worker. */
export type BuildArtifactVerifier = (
  bytes: Uint8Array,
  attestation: Attestation,
  intent: BuildIntent,
  spec: AppSpec,
) => Promise<boolean>

/** Private generated artifacts use canonical media storage but never become public
 * media assets. The durable reservation is keyed by a lease epoch, so a late
 * worker cannot overwrite the next worker's staged object or promote its bytes. */
export class AppBuildArtifacts {
  constructor(
    private readonly pool: AppSettingsPool,
    private readonly storage: BuildArtifactStorage,
    private readonly authorize: (scope: VerifiedScope) => Promise<boolean>,
    private readonly supports: (intent: BuildIntent) => boolean,
    private readonly verify?: BuildArtifactVerifier,
  ) {}

  private async tx<T>(fn: (db: Client) => Promise<T>) {
    const db = await this.pool.connect()
    try {
      await db.query('BEGIN')
      const result = await fn(db)
      await db.query('COMMIT')
      return result
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    } finally {
      db.release()
    }
  }
  private async lockedRun(db: Client, runId: string): Promise<Run> {
    if (!uuid(runId)) throw notFound()
    const row = (
      await db.query<Run>(
        'SELECT r.id,r.state,r.epoch,r.worker_id,r.lease_until,r.source_digest,r.attestation,i.intent,i.digest FROM app_builder_build_runs r JOIN app_builder_build_intents i ON i.id=r.intent_id WHERE r.id=$1 FOR UPDATE OF r',
        [runId],
      )
    ).rows[0]
    if (!row || hash(row.intent) !== row.digest) throw notFound()
    return row
  }
  private async current(db: Client, row: Run, scope = scopeOf(row.intent), requireRunner = true) {
    if (
      !matches(scope, row.intent) ||
      !(await this.authorize(scope)) ||
      (requireRunner && !this.supports(row.intent))
    )
      throw notFound()
    const found = (
      await db.query<{ spec: unknown; spec_digest: string }>(
        'SELECT r.spec,r.spec_digest FROM app_builder_apps a JOIN app_builder_revisions r ON r.site_id=a.site_id AND r.app_id=a.app_id AND r.revision=a.latest_revision WHERE a.site_id=$1 AND a.app_id=$2 AND a.audience=$3 FOR UPDATE OF a',
        [scope.siteId, scope.appId, scope.audience],
      )
    ).rows[0]
    const spec = AppSpecSchema.safeParse(found?.spec)
    if (
      !found ||
      !spec.success ||
      hash(spec.data) !== found.spec_digest ||
      !validateBuildIntent(row.intent, scope, spec.data, found.spec_digest)
    )
      throw notFound()
    return spec.data
  }
  private async activeLease(db: Client, row: Run, worker: string, epoch: number) {
    if (
      row.state !== 'running' ||
      row.worker_id !== worker ||
      row.epoch !== epoch ||
      !row.source_digest
    )
      throw notFound()
    const q = await db.query(
      "SELECT id FROM app_builder_build_runs WHERE id=$1 AND state='running' AND worker_id=$2 AND epoch=$3 AND lease_until>clock_timestamp()",
      [row.id, worker, epoch],
    )
    if (q.rows.length !== 1) throw notFound()
  }
  private async readVerified(artifact: Artifact) {
    if (
      !this.storage.capabilities.privateObjects ||
      !validKey(artifact) ||
      artifact.byte_count < 1 ||
      artifact.byte_count > MAX_BUILD_ARTIFACT_BYTES
    )
      throw notFound()
    // Inclusive end asks for one extra byte, detecting an object that grew.
    const stream = await this.storage
      .open(artifact.storage_key, 0, artifact.byte_count)
      .catch(() => null)
    if (!stream) throw notFound()
    const reader = stream.getReader()
    const chunks: Uint8Array[] = []
    let length = 0
    try {
      while (true) {
        const part = await reader.read()
        if (part.done) break
        length += part.value.length
        if (length > artifact.byte_count) throw notFound()
        chunks.push(part.value)
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined)
      throw error
    } finally {
      reader.releaseLock()
    }
    const bytes = Buffer.concat(chunks, length)
    if (length !== artifact.byte_count || sha(bytes) !== artifact.digest) throw notFound()
    return bytes
  }
  private async discard(artifact: Artifact) {
    if (!validKey(artifact)) return
    // Mark discarded first. Never remove a promoted object or another epoch's key.
    const q = await this.pool.query(
      "UPDATE app_builder_artifacts SET state='discarded',updated_at=clock_timestamp() WHERE id=$1 AND state='staging'",
      [artifact.id],
    )
    if (q.rowCount !== 1) {
      // A concurrent sweeper may have already marked this epoch discarded while
      // its bounded write was still returning. Never remove a ready object.
      const row = (
        await this.pool.query<Artifact>('SELECT * FROM app_builder_artifacts WHERE id=$1', [
          artifact.id,
        ])
      ).rows[0]
      if (
        !row ||
        row.storage_key !== artifact.storage_key ||
        !['discarded', 'purged'].includes(row.state)
      )
        return
    }
    try {
      await this.storage.remove(artifact.storage_key)
      await this.pool.query(
        "UPDATE app_builder_artifacts SET state='purged',updated_at=clock_timestamp() WHERE id=$1 AND state='discarded'",
        [artifact.id],
      )
    } catch {
      /* durable discarded reservation remains for the sweeper */
    }
  }

  async promote(runId: string, worker: string, epoch: number, bytes: Uint8Array, input: unknown) {
    if (
      !this.verify ||
      !this.storage.capabilities.privateObjects ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(worker) ||
      !Number.isSafeInteger(epoch) ||
      epoch < 1 ||
      bytes.length < 1 ||
      bytes.length > MAX_BUILD_ARTIFACT_BYTES
    )
      throw notFound()
    // Snapshot before the asynchronous verifier: caller mutation cannot change the staged bytes.
    const copy = Buffer.from(bytes),
      digest = sha(copy)
    const preliminary = await this.tx(async (db) => {
      const run = await this.lockedRun(db, runId),
        spec = await this.current(db, run)
      const attestation = matchAttestation(input, run.intent, runId, run.digest)
      if (
        !attestation ||
        attestation.target !== 'android' ||
        !['apk', 'aab'].includes(attestation.output) ||
        attestation.artifactDigest !== digest ||
        attestation.artifactBytes !== copy.length
      )
        throw notFound()
      const prior = (
        await db.query<Artifact>(
          'SELECT * FROM app_builder_artifacts WHERE run_id=$1 AND epoch=$2',
          [runId, epoch],
        )
      ).rows[0]
      if (
        run.state === 'succeeded' &&
        prior?.state === 'ready' &&
        prior.worker_id === worker &&
        prior.digest === digest &&
        validKey(prior) &&
        run.attestation &&
        hash(run.attestation) === hash(attestation) &&
        hash(prior.attestation) === hash(attestation)
      )
        return { run, spec, attestation, prior }
      await this.activeLease(db, run, worker, epoch)
      if (prior) throw conflict()
      return { run, spec, attestation, prior: null }
    })
    if (preliminary.prior) return preliminary.prior.attestation
    if (
      !(await this.verify(
        copy,
        preliminary.attestation,
        preliminary.run.intent,
        preliminary.spec,
      )) ||
      sha(copy) !== digest
    )
      throw notFound()
    const artifact = await this.tx(async (db) => {
      // A bounded installation-level quota transaction; no storage write holds a DB lock.
      await db.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('app-builder-artifact-quota-v1',0))",
      )
      const run = await this.lockedRun(db, runId)
      await this.current(db, run)
      await this.activeLease(db, run, worker, epoch)
      if (run.digest !== preliminary.run.digest) throw notFound()
      if (
        (
          await db.query('SELECT id FROM app_builder_artifacts WHERE run_id=$1 AND epoch=$2', [
            runId,
            epoch,
          ])
        ).rows.length
      )
        throw conflict()
      const { rows } = await db.query<{ total: string; site: string }>(
        "SELECT COALESCE(sum(byte_count),0) AS total, COALESCE(sum(byte_count) FILTER (WHERE site_id=$1),0) AS site FROM app_builder_artifacts WHERE state IN ('staging','ready','discarded')",
        [run.intent.siteId],
      )
      if (
        Number(rows[0].total) + copy.length > INSTALLATION_QUOTA ||
        Number(rows[0].site) + copy.length > SITE_QUOTA
      )
        throw busy()
      const id = randomUUID(),
        key =
          'app-build-private/' +
          run.intent.siteId +
          '/' +
          run.intent.appId +
          '/' +
          runId +
          '/' +
          epoch +
          '/' +
          id
      const a = (
        await db.query<Artifact>(
          "INSERT INTO app_builder_artifacts(id,run_id,site_id,app_id,epoch,worker_id,format,digest,byte_count,storage_key,attestation,state) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'staging') RETURNING *",
          [
            id,
            runId,
            run.intent.siteId,
            run.intent.appId,
            epoch,
            worker,
            preliminary.attestation.output,
            digest,
            copy.length,
            key,
            JSON.stringify(preliminary.attestation),
          ],
        )
      ).rows[0]
      return a
    })
    try {
      await this.storage.put(artifact.storage_key, copy, mime(artifact.format))
      await this.readVerified(artifact)
      return await this.tx(async (db) => {
        const run = await this.lockedRun(db, runId)
        await this.current(db, run)
        await this.activeLease(db, run, worker, epoch)
        if (run.digest !== preliminary.run.digest) throw notFound()
        const changed = await db.query(
          "UPDATE app_builder_build_runs SET state='succeeded',progress=100,epoch=epoch+1,worker_id=NULL,lease_until=NULL,attestation=$4,updated_at=clock_timestamp() WHERE id=$1 AND state='running' AND worker_id=$2 AND epoch=$3 AND lease_until>clock_timestamp()",
          [runId, worker, epoch, JSON.stringify(artifact.attestation)],
        )
        if (changed.rowCount !== 1) throw notFound()
        if (
          (
            await db.query(
              "UPDATE app_builder_artifacts SET state='ready',updated_at=clock_timestamp() WHERE id=$1 AND state='staging'",
              [artifact.id],
            )
          ).rowCount !== 1
        )
          throw notFound()
        return artifact.attestation
      })
    } catch (error) {
      await this.discard(artifact)
      throw error
    }
  }

  private async ready(db: Client, runId: string, scope: VerifiedScope) {
    const run = await this.lockedRun(db, runId)
    await this.current(db, run, scope, false)
    if (run.state !== 'succeeded') throw notFound()
    const artifact = (
      await db.query<Artifact>(
        "SELECT * FROM app_builder_artifacts WHERE run_id=$1 AND site_id=$2 AND app_id=$3 AND state='ready' FOR UPDATE",
        [runId, scope.siteId, scope.appId],
      )
    ).rows[0]
    if (
      !artifact ||
      !matchAttestation(artifact.attestation, run.intent, runId, run.digest) ||
      !validKey(artifact) ||
      !run.attestation ||
      hash(run.attestation) !== hash(artifact.attestation) ||
      artifact.format !== artifact.attestation.output ||
      artifact.digest !== artifact.attestation.artifactDigest ||
      artifact.byte_count !== artifact.attestation.artifactBytes
    )
      throw notFound()
    return artifact
  }
  async issueTicket(scope: VerifiedScope, sessionId: string, runId: string) {
    if (!uuid(sessionId)) throw notFound()
    return this.tx(async (db) => {
      const artifact = await this.ready(db, runId, scope)
      // Bound capability churn even for an authenticated operator. Expired tokens are pruned.
      await db.query(
        "DELETE FROM app_builder_artifact_tickets WHERE artifact_id=$1 AND expires_at<clock_timestamp()-interval '1 day'",
        [artifact.id],
      )
      const count = await db.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM app_builder_artifact_tickets WHERE artifact_id=$1 AND created_at>clock_timestamp()-interval '1 day'",
        [artifact.id],
      )
      if (count.rows[0].n >= 128) throw busy()
      // One live capability per authenticated session and artifact. Tokens are never persisted.
      await db.query(
        'UPDATE app_builder_artifact_tickets SET revoked_at=clock_timestamp() WHERE artifact_id=$1 AND actor_id=$2 AND session_id=$3 AND consumed_at IS NULL AND revoked_at IS NULL',
        [artifact.id, scope.actorId, sessionId],
      )
      const token = randomBytes(32).toString('base64url')
      const result = await db.query<{ expires_at: Date }>(
        "INSERT INTO app_builder_artifact_tickets(token_hash,artifact_id,actor_id,session_id,permission_revision,expires_at) VALUES($1,$2,$3,$4,$5,clock_timestamp()+interval '5 minutes') RETURNING expires_at",
        [sha(token), artifact.id, scope.actorId, sessionId, scope.permissionRevision],
      )
      return {
        token,
        expiresAt: result.rows[0].expires_at,
        format: artifact.format,
        digest: artifact.digest,
        bytes: artifact.byte_count,
      }
    })
  }
  async revokeTicket(scope: VerifiedScope, sessionId: string, runId: string, token: string) {
    if (!uuid(sessionId) || !tokenPattern.test(token)) throw notFound()
    return this.tx(async (db) => {
      const a = await this.ready(db, runId, scope)
      const q = await db.query(
        'UPDATE app_builder_artifact_tickets SET revoked_at=clock_timestamp() WHERE token_hash=$1 AND artifact_id=$2 AND actor_id=$3 AND session_id=$4 AND permission_revision=$5 AND revoked_at IS NULL AND consumed_at IS NULL',
        [sha(token), a.id, scope.actorId, sessionId, scope.permissionRevision],
      )
      if (q.rowCount !== 1) throw notFound()
      return true
    })
  }
  async download(scope: VerifiedScope, sessionId: string, runId: string, token: string) {
    if (!uuid(sessionId) || !tokenPattern.test(token)) throw notFound()
    const artifact = await this.tx(async (db) => {
      const a = await this.ready(db, runId, scope)
      const q = await db.query(
        'UPDATE app_builder_artifact_tickets SET consumed_at=clock_timestamp() WHERE token_hash=$1 AND artifact_id=$2 AND actor_id=$3 AND session_id=$4 AND permission_revision=$5 AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at>clock_timestamp()',
        [sha(token), a.id, scope.actorId, sessionId, scope.permissionRevision],
      )
      if (q.rowCount !== 1) throw notFound()
      return a
    })
    const bytes = await this.readVerified(artifact)
    await this.tx(async (db) => {
      if ((await this.ready(db, runId, scope)).id !== artifact.id) throw notFound()
    })
    return {
      bytes,
      format: artifact.format,
      digest: artifact.digest,
      mimeType: mime(artifact.format),
    }
  }
  /** Sweep only durable abandoned staging reservations, never ready artifacts.
   * The write grace is longer than maximum configured native build duration. */
  async sweepStaging() {
    const stale = await this.pool.query<Artifact>(
      "UPDATE app_builder_artifacts a SET state='discarded',updated_at=clock_timestamp() FROM app_builder_build_runs r WHERE a.run_id=r.id AND a.state='staging' AND a.created_at<clock_timestamp()-interval '30 minutes' AND (r.state<>'running' OR r.epoch<>a.epoch OR r.lease_until<=clock_timestamp()) RETURNING a.*",
    )
    const abandoned = await this.pool.query<Artifact>(
      "SELECT * FROM app_builder_artifacts WHERE state='discarded' ORDER BY updated_at LIMIT 8",
    )
    for (const a of abandoned.rows) {
      if (!validKey(a)) continue
      try {
        await this.storage.remove(a.storage_key)
        await this.pool.query(
          "UPDATE app_builder_artifacts SET state='purged',updated_at=clock_timestamp() WHERE id=$1 AND state='discarded'",
          [a.id],
        )
      } catch {
        /* retain reservation */
      }
    }
    return stale.rowCount ?? 0
  }
}
