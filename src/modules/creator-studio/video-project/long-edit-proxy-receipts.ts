import type { Payload } from 'payload'
import type { SubmissionActor } from '../submission-targets'
import type { LongEditSourceReceipt } from './long-edit-proxy-snapshot'

/** Expiration never touches the original or existing editing-copy objects. */
export async function cleanupExpiredLongEditSourceReceipts(payload: Payload) {
  await payload.db.pool.query(
    'DELETE FROM creator_long_edit_source_receipts WHERE expires_at <= now()',
  )
}

/**
 * Only call under the existing edit proxy worker lock, after current owner/site
 * and source version checks. The lock serializes admission, reads and minting
 * across workers. The read uses a fixed TTL, not sliding retention.
 */
export async function reuseLongEditSourceReceipt(
  payload: Payload,
  actor: SubmissionActor,
  assetId: string,
  versionKey: string,
  isAuthentic: (receipt: LongEditSourceReceipt) => boolean,
  mint: () => Promise<LongEditSourceReceipt>,
  signal: AbortSignal,
): Promise<LongEditSourceReceipt> {
  const scope = [actor.siteId, actor.memberId, assetId, versionKey]
  const pool = payload.db.pool
  const { rows } = await pool.query<LongEditSourceReceipt>(
    `SELECT body, seal FROM creator_long_edit_source_receipts
     WHERE site_id=$1 AND owner_id=$2 AND asset_id=$3 AND version_key=$4 AND expires_at>now()`,
    scope,
  )
  signal.throwIfAborted()
  if (rows[0] && isAuthentic(rows[0])) return rows[0]

  // Invalid tags (including after key rotation) and old versions for this
  // owned asset are disposable. No other tenant can select or replace them.
  await cleanupExpiredLongEditSourceReceipts(payload)
  await pool.query(
    `DELETE FROM creator_long_edit_source_receipts
     WHERE site_id=$1 AND owner_id=$2 AND asset_id=$3`,
    scope.slice(0, 3),
  )
  const usage = (
    await pool.query<{ total: number; owned: number }>(
      `SELECT count(*)::int AS total,
       count(*) FILTER (WHERE site_id=$1 AND owner_id=$2)::int AS owned
       FROM creator_long_edit_source_receipts`,
      scope.slice(0, 2),
    )
  ).rows[0]
  if (!usage || usage.total >= 64 || usage.owned >= 4)
    throw new Error('The longer edit source cache limit has been reached.')

  signal.throwIfAborted()
  const receipt = await mint()
  signal.throwIfAborted()
  if (!isAuthentic(receipt)) throw new Error('Could not attest the longer edit source.')
  await pool.query(
    `INSERT INTO creator_long_edit_source_receipts(site_id, owner_id, asset_id, version_key, body, seal)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [...scope, receipt.body, receipt.seal],
  )
  signal.throwIfAborted()
  return receipt
}
