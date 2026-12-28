import { createHash, randomUUID } from 'node:crypto'
import { canonicalAppJSON, type AppSpec } from './contracts'
import { AppSettingsError, type AppSettingsPool } from './settings'
import type { draftSubmissionPacket } from './submission-desk'

type Packet = ReturnType<typeof draftSubmissionPacket>
type Row = { id: string; digest: string; packet: Packet }
const sha = (v: unknown) => createHash('sha256').update(canonicalAppJSON(v)).digest('hex')
const missing = () =>
  new AppSettingsError('app-submission:not-found', 404, 'Submission packet unavailable.')
const conflict = () =>
  new AppSettingsError(
    'app-submission:conflict',
    409,
    'The app or source changed. Prepare a new reviewed packet.',
  )
const result = (row: Row) => {
  if (sha(row.packet) !== row.digest) throw conflict()
  return { id: row.id, digest: row.digest, packet: row.packet }
}
export async function saveSubmissionPacket(
  pool: AppSettingsPool,
  spec: AppSpec,
  actorId: string,
  key: string,
  packet: Packet,
  authorize: () => Promise<boolean>,
) {
  if (
    packet.siteId !== spec.siteId ||
    packet.appId !== spec.appId ||
    packet.specRevision !== spec.revision ||
    packet.specDigest !== sha(spec)
  )
    throw conflict()
  const digest = sha(packet)
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    if (!(await authorize())) throw missing()
    const current = (
      await db.query<{ spec_digest: string }>(
        'SELECT r.spec_digest FROM app_builder_apps a JOIN app_builder_revisions r ON r.site_id=a.site_id AND r.app_id=a.app_id AND r.revision=a.latest_revision WHERE a.site_id=$1 AND a.app_id=$2 AND a.audience=$3 FOR UPDATE OF a',
        [spec.siteId, spec.appId, spec.audience],
      )
    ).rows[0]
    if (current?.spec_digest !== packet.specDigest) throw conflict()
    const old = (
      await db.query<Row>(
        'SELECT id,digest,packet FROM app_builder_submission_packets WHERE site_id=$1 AND app_id=$2 AND actor_id=$3 AND idempotency_key=$4',
        [spec.siteId, spec.appId, actorId, key],
      )
    ).rows[0]
    if (!(await authorize())) throw missing()
    if (old) {
      if (old.digest !== digest) throw conflict()
      await db.query('COMMIT')
      return result(old)
    }
    const row = (
      await db.query<Row>(
        'INSERT INTO app_builder_submission_packets(id,site_id,app_id,spec_revision,platform,digest,packet,actor_id,idempotency_key) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9) RETURNING id,digest,packet',
        [
          randomUUID(),
          spec.siteId,
          spec.appId,
          spec.revision,
          packet.platform,
          digest,
          JSON.stringify(packet),
          actorId,
          key,
        ],
      )
    ).rows[0]
    await db.query('COMMIT')
    return result(row)
  } catch (e) {
    await db.query('ROLLBACK')
    throw e
  } finally {
    db.release()
  }
}
export async function readSubmissionPacket(
  pool: AppSettingsPool,
  spec: AppSpec,
  id: string,
  authorize: () => Promise<boolean>,
) {
  if (!(await authorize())) throw missing()
  const row = (
    await pool.query<Row>(
      'SELECT id,digest,packet FROM app_builder_submission_packets WHERE id=$1 AND site_id=$2 AND app_id=$3',
      [id, spec.siteId, spec.appId],
    )
  ).rows[0]
  if (!row || row.packet.audience !== spec.audience || !(await authorize())) throw missing()
  return result(row)
}
