/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Payload } from 'payload'

import { hasEntitlement } from '../commerce/subscription-service'
import { executeDbQuery } from '../community/db-query'
import { checkOperatorRecordAccess } from '../operations/operator-grants'
import { canDiscoverPublic } from '../public/contracts'

/**
 * RC4-06 WS-5: event RSVPs (#18).
 *
 * Until this pass Events had no RSVP at all — only an external
 * `registrationUrl` — and the events collection's `capacity` field
 * was validated but never enforced. This service is the enforcement:
 * registrations live in the raw-SQL `event_rsvps` side table (see
 * migration 20261204_130000_rc406_event_rsvps) in the RC4-05
 * community pattern.
 *
 * Identity model: member-only. An RSVP is a claim on a seat gated by
 * the same entitlement policy as the public read path, so it keys on
 * the stable member id. There are no guest RSVPs in this pass.
 *
 * Waitlist: when confirmed registrations reach capacity, further
 * registrations are WAITLISTED (not refused). Cancelling a confirmed
 * RSVP promotes the earliest waitlisted registration if the current
 * capacity has room, inside the same transaction.
 *
 * Race safety: register/cancel run in one transaction on a single
 * pooled connection and take `SELECT ... FOR UPDATE` on the events
 * row first, serializing all seat accounting for that event. The
 * capacity count and the insert therefore cannot interleave with a
 * concurrent registration — parallel registrations for the last seat
 * produce exactly one confirmed RSVP.
 */

export type EventRsvpStatus = 'confirmed' | 'cancelled' | 'waitlisted'

export interface EventRsvp {
  id: string
  eventId: string
  siteId: string
  memberId: string
  status: EventRsvpStatus
  idempotencyKey: string
  createdAt: string
  updatedAt: string
}

export class EventRsvpError extends Error {
  status: number
  code: string
  constructor(message: string, status = 400, code = 'EVENT_RSVP_ERROR') {
    super(message)
    this.name = 'EventRsvpError'
    this.status = status
    this.code = code
  }
}

interface RsvpRow {
  id: string
  event_id: string
  site_id: string
  member_id: string
  status: EventRsvpStatus
  idempotency_key: string
  created_at: string | Date
  updated_at: string | Date
}

const toIso = (value: string | Date) =>
  value instanceof Date ? value.toISOString() : new Date(value).toISOString()

const toRsvp = (row: RsvpRow): EventRsvp => ({
  id: String(row.id),
  eventId: String(row.event_id),
  siteId: String(row.site_id),
  memberId: String(row.member_id),
  status: row.status,
  idempotencyKey: String(row.idempotency_key),
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
})

const relationId = (value: unknown) =>
  typeof value === 'string' ? value : String((value as { id?: unknown } | null)?.id ?? '')

type RawEvent = Record<string, any>

async function loadEvent(payload: Payload, eventId: string): Promise<RawEvent> {
  let event: RawEvent | null = null
  try {
    event = (await payload.findByID({
      collection: 'events',
      id: eventId,
      depth: 0,
      overrideAccess: true,
    } as never)) as unknown as RawEvent
  } catch {
    event = null
  }
  if (!event) throw new EventRsvpError('Event not found', 404, 'EVENT_NOT_FOUND')
  return event
}

/**
 * The entitlement half of events/public.ts `canReadEvent`, with the
 * member id passed explicitly instead of read from request headers:
 * no policy → open; a policy → the member needs a live grant for that
 * site/resource/capability via the shared `hasEntitlement` check.
 */
async function assertMemberMayRsvp(payload: Payload, event: RawEvent, memberId: string) {
  const siteId = relationId(event.site)
  // Fail closed with the public path's shape: an event the member
  // could not discover publicly (draft, private, suspended, …) reads
  // as not found, never as a distinguishable refusal.
  if (!canDiscoverPublic(event)) throw new EventRsvpError('Event not found', 404, 'EVENT_NOT_FOUND')
  const required = event.requiredEntitlement as
    | { resource?: unknown; capability?: unknown; scope?: unknown }
    | null
    | undefined
  if (
    required &&
    typeof required.resource === 'string' &&
    typeof required.capability === 'string'
  ) {
    const entitled = await hasEntitlement(payload as never, {
      subjectId: memberId,
      siteId,
      resource: required.resource,
      capability: required.capability,
      ...(typeof required.scope === 'string' ? { scope: required.scope } : {}),
    })
    if (!entitled)
      throw new EventRsvpError(
        'This event requires an entitlement the member does not hold.',
        403,
        'EVENT_ENTITLEMENT_REQUIRED',
      )
  }
  return siteId
}

type PoolClient = {
  query: (text: string, values?: unknown[]) => Promise<{ rows: any[] }>
  release: () => void
}

/**
 * Runs `work` in one transaction on one pooled connection so the
 * event-row lock, the capacity count and the write are atomic. The
 * Payload postgres adapter always exposes `db.pool`; anything else
 * fails closed rather than running seat accounting unlocked.
 */
async function withEventTransaction<T>(
  payload: Payload,
  work: (query: PoolClient['query']) => Promise<T>,
): Promise<T> {
  const pool = (payload.db as any)?.pool as { connect?: () => Promise<PoolClient> } | undefined
  if (!pool?.connect)
    throw new EventRsvpError('Transactional storage unavailable', 503, 'EVENT_RSVP_DB_UNAVAILABLE')
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await work(client.query.bind(client))
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

const RSVP_COLUMNS =
  'id, event_id, site_id, member_id, status, idempotency_key, created_at, updated_at'

async function lockEventCapacity(query: PoolClient['query'], eventId: string) {
  const result = await query('SELECT capacity FROM events WHERE id=$1 FOR UPDATE', [eventId])
  const event = result.rows[0] as { capacity: number | null } | undefined
  if (!event) throw new EventRsvpError('Event not found', 404, 'EVENT_NOT_FOUND')
  return event.capacity == null ? null : Math.max(1, Math.floor(Number(event.capacity)))
}

async function hasOpenSeat(query: PoolClient['query'], eventId: string, capacity: number | null) {
  if (capacity == null) return true
  const result = await query(
    `SELECT COUNT(*)::int AS count FROM event_rsvps WHERE event_id=$1 AND status='confirmed'`,
    [eventId],
  )
  return Number(result.rows[0]?.count ?? 0) < capacity
}

async function findByIdempotencyKey(
  query: PoolClient['query'] | null,
  payload: Payload,
  key: string,
): Promise<EventRsvp | null> {
  const rows = query
    ? ((await query(`SELECT ${RSVP_COLUMNS} FROM event_rsvps WHERE idempotency_key=$1`, [key]))
        .rows as RsvpRow[])
    : await executeDbQuery<RsvpRow>(
        payload,
        `SELECT ${RSVP_COLUMNS} FROM event_rsvps WHERE idempotency_key=$1`,
        [key],
      )
  return rows[0] ? toRsvp(rows[0]) : null
}

async function findActiveRsvp(
  payload: Payload,
  eventId: string,
  memberId: string,
): Promise<EventRsvp | null> {
  const rows = await executeDbQuery<RsvpRow>(
    payload,
    `SELECT ${RSVP_COLUMNS} FROM event_rsvps
     WHERE event_id=$1 AND member_id=$2 AND status <> 'cancelled'`,
    [eventId, memberId],
  )
  return rows[0] ? toRsvp(rows[0]) : null
}

export async function registerRsvp(
  payload: Payload,
  input: { eventId: string; memberId: string; idempotencyKey?: string },
): Promise<EventRsvp> {
  const eventId = String(input.eventId ?? '')
  const memberId = String(input.memberId ?? '')
  if (!eventId || !memberId)
    throw new EventRsvpError(
      'An event and a member are required to RSVP.',
      422,
      'EVENT_RSVP_INVALID',
    )
  const event = await loadEvent(payload, eventId)
  const siteId = await assertMemberMayRsvp(payload, event, memberId)
  const idempotencyKey = input.idempotencyKey?.trim() || `rsvp:${eventId}:${memberId}`
  try {
    return await withEventTransaction(payload, async (query) => {
      // Serialize seat accounting for this event.
      const capacity = await lockEventCapacity(query, eventId)

      // Idempotent replay: the same key returns the original record.
      const byKey = await findByIdempotencyKey(query, payload, idempotencyKey)
      if (byKey) {
        if (byKey.eventId !== eventId || byKey.memberId !== memberId)
          throw new EventRsvpError(
            'Idempotency key already used for a different registration.',
            409,
            'EVENT_RSVP_IDEMPOTENCY_CONFLICT',
          )
        if (byKey.status !== 'cancelled') return byKey
        // A cancelled record under the caller's key is revived in
        // place below (its key stays stable); fall through with its id.
      }

      // One active registration per member: a second register (any
      // key) returns the existing record instead of double-seating.
      const active = (await query(
        `SELECT ${RSVP_COLUMNS} FROM event_rsvps
         WHERE event_id=$1 AND member_id=$2 AND status <> 'cancelled'`,
        [eventId, memberId],
      )) as { rows: RsvpRow[] }
      if (active.rows[0]) return toRsvp(active.rows[0])

      const status: EventRsvpStatus = (await hasOpenSeat(query, eventId, capacity))
        ? 'confirmed'
        : 'waitlisted'

      if (byKey) {
        // Revive the cancelled row that owns this key.
        const revived = (await query(
          `UPDATE event_rsvps SET status=$2, updated_at=now()
           WHERE id=$1 RETURNING ${RSVP_COLUMNS}`,
          [byKey.id, status],
        )) as { rows: RsvpRow[] }
        if (revived.rows[0]) return toRsvp(revived.rows[0])
      }
      const inserted = (await query(
        `INSERT INTO event_rsvps (event_id, site_id, member_id, status, idempotency_key)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING ${RSVP_COLUMNS}`,
        [eventId, siteId, memberId, status, idempotencyKey],
      )) as { rows: RsvpRow[] }
      if (inserted.rows[0]) return toRsvp(inserted.rows[0])
      // Lost a same-key race: the winner's row is the answer.
      const winner = await findByIdempotencyKey(query, payload, idempotencyKey)
      if (winner) return winner
      throw new EventRsvpError('Registration could not be recorded.', 500, 'EVENT_RSVP_FAILED')
    })
  } catch (error) {
    // The one-active-per-member partial unique index fired (a race the
    // row lock could not see, e.g. a registration for the same member
    // under a different key on another event row lock ordering): the
    // existing record is the idempotent answer.
    if ((error as { code?: string })?.code === '23505') {
      const existing =
        (await findByIdempotencyKey(null, payload, idempotencyKey)) ??
        (await findActiveRsvp(payload, eventId, memberId))
      if (existing) return existing
    }
    throw error
  }
}

export async function cancelRsvp(
  payload: Payload,
  input: { eventId: string; memberId: string },
): Promise<{ cancelled: EventRsvp; promoted: EventRsvp | null }> {
  const eventId = String(input.eventId ?? '')
  const memberId = String(input.memberId ?? '')
  if (!eventId || !memberId)
    throw new EventRsvpError(
      'An event and a member are required to cancel.',
      422,
      'EVENT_RSVP_INVALID',
    )
  return withEventTransaction(payload, async (query) => {
    const capacity = await lockEventCapacity(query, eventId)
    const mine = (await query(
      `SELECT ${RSVP_COLUMNS} FROM event_rsvps
       WHERE event_id=$1 AND member_id=$2 AND status <> 'cancelled'`,
      [eventId, memberId],
    )) as { rows: RsvpRow[] }
    const current = mine.rows[0]
    if (!current) throw new EventRsvpError('No active RSVP to cancel.', 404, 'RSVP_NOT_FOUND')
    const updated = (await query(
      `UPDATE event_rsvps SET status='cancelled', updated_at=now()
       WHERE id=$1 RETURNING ${RSVP_COLUMNS}`,
      [current.id],
    )) as { rows: RsvpRow[] }
    let promoted: EventRsvp | null = null
    // If an organizer lowered capacity, a cancellation may only bring
    // the confirmed count down to the new limit, not free an actual seat.
    if (current.status === 'confirmed' && (await hasOpenSeat(query, eventId, capacity))) {
      // The freed seat goes to the earliest waitlisted registration.
      const next = (await query(
        `UPDATE event_rsvps SET status='confirmed', updated_at=now()
         WHERE id = (
           SELECT id FROM event_rsvps
           WHERE event_id=$1 AND status='waitlisted'
           ORDER BY created_at ASC, id ASC
           LIMIT 1
         )
         RETURNING ${RSVP_COLUMNS}`,
        [eventId],
      )) as { rows: RsvpRow[] }
      promoted = next.rows[0] ? toRsvp(next.rows[0]) : null
    }
    return { cancelled: toRsvp(updated.rows[0]!), promoted }
  })
}

async function assertOperatorForEvent(payload: Payload, eventId: string, user: unknown) {
  const allowed = await checkOperatorRecordAccess(payload, user as never, 'events', eventId).catch(
    () => false,
  )
  if (!allowed)
    throw new EventRsvpError(
      'Operator access to this event is required.',
      403,
      'EVENT_RSVP_FORBIDDEN',
    )
}

/** Operator readback: every RSVP for one event, site-scoped via the operator grant check on the event itself. */
export async function listRsvps(
  payload: Payload,
  input: { eventId: string; user: unknown },
): Promise<EventRsvp[]> {
  const event = await loadEvent(payload, String(input.eventId ?? ''))
  await assertOperatorForEvent(payload, String(event.id), input.user)
  const rows = await executeDbQuery<RsvpRow>(
    payload,
    `SELECT ${RSVP_COLUMNS} FROM event_rsvps
     WHERE event_id=$1 AND site_id=$2
     ORDER BY created_at ASC, id ASC`,
    [String(event.id), relationId(event.site)],
  )
  return rows.map(toRsvp)
}

export async function countRsvpsByStatus(
  payload: Payload,
  input: { eventId: string; user: unknown },
): Promise<Record<EventRsvpStatus, number>> {
  const event = await loadEvent(payload, String(input.eventId ?? ''))
  await assertOperatorForEvent(payload, String(event.id), input.user)
  const rows = await executeDbQuery<{ status: EventRsvpStatus; count: number }>(
    payload,
    `SELECT status, COUNT(*)::int AS count FROM event_rsvps
     WHERE event_id=$1 AND site_id=$2 GROUP BY status`,
    [String(event.id), relationId(event.site)],
  )
  const counts: Record<EventRsvpStatus, number> = { confirmed: 0, cancelled: 0, waitlisted: 0 }
  for (const row of rows) counts[row.status] = Number(row.count)
  return counts
}
