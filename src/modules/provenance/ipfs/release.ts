import { randomUUID } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'
import { inProvenanceTransaction } from '../database'
import { withPublicRaster } from './snapshot'
import { pinPublicBlock, unpinOwnedBlock } from './transport'

type Scope = { site: string; contentId: string; actor: string }
type ExportRow = {
  id: string
  cid: string
  site_id: string
  content_id: string
  fingerprint: string
  node_id: string
  desired: boolean
  receipt: string
}

export async function previewRaster(payload: Payload, scope: Scope) {
  return withPublicRaster(payload, scope.contentId, scope.site, async (block) => ({
    fingerprint: block.fingerprint,
    bytes: block.bytes.byteLength,
  }))
}

export async function approveRaster(
  payload: Payload,
  scope: Scope,
  fingerprint: string,
  node: string,
) {
  const id = await withPublicRaster(payload, scope.contentId, scope.site, async (block, db) => {
    if (block.fingerprint !== fingerprint) return null
    const result = await db.execute(sql`
      INSERT INTO rc411_public_exports (id, site_id, content_id, actor_id, media_id, revision_id, node_id, cid, fingerprint, receipt)
      VALUES (${randomUUID()}, ${scope.site}, ${scope.contentId}, ${scope.actor}, ${block.mediaId}, ${block.revisionId}, ${node}, ${block.cid}, ${fingerprint}, 'pending')
      ON CONFLICT (site_id, content_id, node_id, fingerprint) DO UPDATE SET
        desired=true, actor_id=excluded.actor_id, consent_at=excluded.consent_at,
        receipt=CASE WHEN rc411_public_exports.desired THEN rc411_public_exports.receipt ELSE 'pending' END
      RETURNING id`)
    return String(result.rows[0]?.id)
  })
  return id ? { id, receipt: await performPin(payload, id, scope) } : null
}

async function rowByScope(payload: Payload, id: string, scope: Scope) {
  return inProvenanceTransaction(
    payload,
    async (_store, db) =>
      (
        await db.execute(sql`
    SELECT * FROM rc411_public_exports WHERE id=${id} AND site_id=${scope.site} AND content_id=${scope.contentId}
  `)
      ).rows[0] as ExportRow | undefined,
  )
}

async function performPin(payload: Payload, id: string, scope: Scope): Promise<string> {
  const row = await rowByScope(payload, id, scope)
  if (!row || !row.desired || row.node_id !== process.env.RENEGADE_IPFS_NODE_ID)
    return 'not_available'
  const state = await withPublicRaster(payload, scope.contentId, scope.site, async (block, db) => {
    if (block.fingerprint !== row.fingerprint || block.cid !== row.cid) return null
    await db.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${row.node_id + ':' + row.cid}, 0))`,
    )
    const latest = (
      await db.execute(sql`SELECT desired, receipt FROM rc411_public_exports
      WHERE id=${id} FOR UPDATE`)
    ).rows[0]
    if (!latest?.desired) return 'withdrawn'
    let receipt = 'unknown'
    try {
      // Reconciles by CID before any repeat upload; no upload if already pinned.
      await pinPublicBlock(block)
      receipt = 'pinned'
    } catch {
      // The node may have accepted the write before a timeout. Never report a false failure/success.
    }
    await db.execute(
      sql`UPDATE rc411_public_exports SET receipt=${receipt}, checked_at=now() WHERE id=${id}`,
    )
    return receipt
  })
  if (!state) {
    // Visibility/bytes changed after consent. Do not send; cleanup any old acknowledgement.
    return withdrawRaster(payload, id, scope)
  }
  return state
}

export async function listRasterExports(payload: Payload, scope: Scope) {
  return inProvenanceTransaction(
    payload,
    async (_store, db) =>
      (
        await db.execute(sql`
    SELECT id, receipt, desired, CASE WHEN receipt='pinned' AND desired THEN cid ELSE NULL END cid
    FROM rc411_public_exports WHERE site_id=${scope.site} AND content_id=${scope.contentId}
    ORDER BY consent_at DESC LIMIT 30
  `)
      ).rows,
  )
}

export async function withdrawRaster(payload: Payload, id: string, scope: Scope): Promise<string> {
  const row = await rowByScope(payload, id, scope)
  if (!row) return 'not_available'
  // Persist intent first, including when the original node is offline.
  await inProvenanceTransaction(payload, async (_store, db) => {
    await db.execute(sql`UPDATE rc411_public_exports SET desired=false, receipt='unpin_pending', checked_at=now()
      WHERE id=${id} AND (desired OR receipt != 'unpinned')`)
  })
  return finishWithdrawal(payload, row)
}

async function finishWithdrawal(payload: Payload, row: ExportRow): Promise<string> {
  return inProvenanceTransaction(payload, async (_store, db) => {
    await db.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${row.node_id + ':' + row.cid}, 0))`,
    )
    const current = (
      await db.execute(sql`SELECT desired FROM rc411_public_exports WHERE id=${row.id} FOR UPDATE`)
    ).rows[0]
    if (!current || current.desired) return 'not_available'
    const others = (
      await db.execute(sql`SELECT id FROM rc411_public_exports WHERE node_id=${row.node_id} AND cid=${row.cid}
      AND desired LIMIT 1`)
    ).rows
    let receipt = 'unpinned'
    if (!others.length) {
      try {
        if (row.node_id !== process.env.RENEGADE_IPFS_NODE_ID)
          throw new Error('Original node not configured.')
        await unpinOwnedBlock(row.cid)
      } catch {
        receipt = 'unpin_pending'
      }
    } else {
      // The same block remains owned by another approved release.
      receipt = 'unpinned'
    }
    await db.execute(
      sql`UPDATE rc411_public_exports SET receipt=${receipt}, checked_at=now() WHERE id=${row.id}`,
    )
    return receipt
  })
}

export async function sweepRasterExports(payload: Payload) {
  if (!process.env.RENEGADE_IPFS_NODE_ID || !process.env.RENEGADE_IPFS_LOOPBACK_PORT) return 0
  const rows = await inProvenanceTransaction(
    payload,
    async (_store, db) =>
      (
        await db.execute(sql`
    SELECT * FROM rc411_public_exports
      WHERE node_id=${process.env.RENEGADE_IPFS_NODE_ID} AND (desired OR receipt='unpin_pending')
      ORDER BY checked_at LIMIT 5`)
      ).rows as unknown as ExportRow[],
  )
  for (const row of rows) {
    const scope = { site: row.site_id, contentId: row.content_id, actor: '' }
    if (row.desired) await performPin(payload, row.id, scope)
    else await finishWithdrawal(payload, row)
  }
  return rows.length
}
