import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, type Payload } from 'payload'
import { currentMemberSession, requestMemberDeletion } from './member-identity'
import { transactionPayload } from '../core/transaction-payload'

const RECENT_AUTH_MS = 5 * 60 * 1000

/** A signed-in account request, never finalization. Replayed revoked sessions fail closed. */
export async function requestRecentMemberDeletion(
  payload: Payload,
  token: string | undefined,
): Promise<{ status: 200; requestedAt: string } | { status: 401 | 409 | 503 }> {
  const actor = await currentMemberSession(payload as never, token, new Date(), {
    touchSession: false,
  })
  if (!actor) return { status: 401 }
  const txId = await payload.db.beginTransaction()
  if (!txId) return { status: 503 }
  const req = await createLocalReq({}, payload)
  req.transactionID = txId
  const tx = transactionPayload(payload, req)
  const db = (
    payload.db as unknown as {
      sessions: Record<
        string,
        { db: { execute: (query: unknown) => Promise<{ rows: unknown[] }> } }
      >
    }
  ).sessions[txId].db
  try {
    // Native device locks precede member/session writes, as on native mutations.
    await db.execute(sql`SELECT id FROM app_builder_native_devices WHERE actor_id=${actor.memberId}::uuid
      AND audience='reader' ORDER BY id FOR UPDATE`)
    const locked = await db.execute(sql`SELECT m.id,s.created_at,s.created_from FROM members m
      JOIN member_sessions s ON s.member_id=m.id
      WHERE m.id=${actor.memberId}::uuid AND s.id=${actor.sessionId}::uuid
      AND m.status IN ('active','restricted') AND m.deletion_requested_at IS NULL
      AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
      FOR UPDATE OF m,s`)
    if (
      locked.rows.length !== 1 ||
      !(await currentMemberSession(tx as never, token, new Date(), { touchSession: false }))
    ) {
      await payload.db.rollbackTransaction(txId)
      return { status: 401 }
    }
    const { created_at, created_from } = locked.rows[0] as {
      created_at: Date | string
      created_from: string
    }
    const now = new Date()
    const age = now.getTime() - new Date(created_at).getTime()
    if (
      !Number.isFinite(age) ||
      age < 0 ||
      age > RECENT_AUTH_MS ||
      !['magic-link', 'passkey', 'oauth', 'recovery'].includes(created_from)
    ) {
      await payload.db.rollbackTransaction(txId)
      return { status: 409 }
    }
    await requestMemberDeletion(tx as never, actor.memberId, now)
    // The canonical helper lists at most 200 sessions. Close the remaining rows
    // in this same transaction, including every native reader binding.
    await db.execute(sql`UPDATE member_sessions SET revoked_at=${now.toISOString()}::timestamptz
      WHERE member_id=${actor.memberId}::uuid AND revoked_at IS NULL`)
    await db.execute(sql`UPDATE app_builder_native_devices SET revoked_at=${now.toISOString()}::timestamptz
      WHERE actor_id=${actor.memberId}::uuid AND audience='reader' AND revoked_at IS NULL`)
    await payload.db.commitTransaction(txId)
    return { status: 200, requestedAt: now.toISOString() }
  } catch {
    await payload.db.rollbackTransaction(txId)
    return { status: 503 }
  }
}
