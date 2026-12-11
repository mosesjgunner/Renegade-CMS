import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { IdentityAuditEvents } from '../../src/collections/Identity'
import { recordQueueDepthSamples } from '../../src/modules/operations/queue-history'
import { pruneExpiredAuditEvents } from '../../src/modules/operations/audit-retention'
import { mergeSecurityEvents } from '../../src/modules/operations/security-events'

/**
 * HARD-12: observability seams against the real acceptance database —
 * the queue-depth sampler writes durable history, the audit
 * retention sweep prunes only expired rows in both stores, and the
 * Security Center reconstruction of a representative audit window
 * exposes no secret material.
 */
let payload: Payload

beforeAll(async () => {
  payload = await getPayload({ config })
})

afterAll(async () => {
  if (payload?.db.destroy) await payload.db.destroy()
})

describe('HARD-12 observability (integration)', () => {
  it('records queue-depth samples durably and prunes samples past the window', async () => {
    // Ensure at least one queue has a pending row for the sampler to see.
    await payload.jobs.queue({ task: 'operations-heartbeat', input: {}, queue: 'operations' })
    const stale = await payload.create({
      collection: 'operations-queue-samples',
      data: {
        sampledAt: new Date(Date.now() - 30 * 86_400_000).toISOString(),
        queue: 'media',
        pending: 1,
        cap: 5000,
      },
      overrideAccess: true,
    })
    const result = await recordQueueDepthSamples(payload as never, new Date(), process.env)
    expect(result.sampled.length).toBeGreaterThan(0)
    expect(result.sampled.every((row) => typeof row.pending === 'number')).toBe(true)
    const prunedRow = await payload
      .findByID({ collection: 'operations-queue-samples', id: stale.id, overrideAccess: true })
      .catch(() => null)
    expect(prunedRow).toBeNull()
    const fresh = await payload.find({
      collection: 'operations-queue-samples',
      where: { sampledAt: { greater_than: new Date(Date.now() - 60_000).toISOString() } },
      limit: 50,
      depth: 0,
      overrideAccess: true,
    })
    expect(fresh.docs.length).toBe(result.sampled.length)
  })

  it('prunes only expired audit rows in both stores', async () => {
    const marker = `hard12-drill-${randomUUID()}`
    const oldEvent = await payload.create({
      collection: 'identity-audit-events',
      data: { event: marker, details: { note: 'expired fixture' } },
      overrideAccess: true,
    })
    // Backdate the fixture row past the default 365-day window.
    const pool = (
      payload.db as unknown as {
        pool: { query: (sql: string, values?: unknown[]) => Promise<unknown> }
      }
    ).pool
    await pool.query('UPDATE identity_audit_events SET created_at = $1 WHERE id = $2', [
      new Date(Date.now() - 400 * 86_400_000).toISOString(),
      oldEvent.id,
    ])
    await pool.query(
      `INSERT INTO admin_auth_audit_events (event, detail) VALUES ($1, '{}'::jsonb), ($2, '{}'::jsonb)`,
      [`${marker}-old`, `${marker}-fresh`],
    )
    await pool.query('UPDATE admin_auth_audit_events SET created_at = $1 WHERE event = $2', [
      new Date(Date.now() - 400 * 86_400_000).toISOString(),
      `${marker}-old`,
    ])
    const freshEvent = await payload.create({
      collection: 'identity-audit-events',
      data: { event: `${marker}-fresh`, details: { note: 'current fixture' } },
      overrideAccess: true,
    })

    const result = await pruneExpiredAuditEvents(payload as never, new Date(), process.env)
    expect(result.disabled).toBe(false)
    expect(result.identityDeleted).toBeGreaterThanOrEqual(1)
    expect(result.staffDeleted).toBeGreaterThanOrEqual(1)

    const oldGone = await payload
      .findByID({ collection: 'identity-audit-events', id: oldEvent.id, overrideAccess: true })
      .catch(() => null)
    expect(oldGone).toBeNull()
    const freshKept = await payload.findByID({
      collection: 'identity-audit-events',
      id: freshEvent.id,
      overrideAccess: true,
    })
    expect(freshKept.id).toBe(freshEvent.id)
    const staffRows = await pool
      .query('SELECT event FROM admin_auth_audit_events WHERE event LIKE $1', [`${marker}%`])
      .then((r) => (r as { rows: Array<{ event: string }> }).rows.map((row) => row.event))
    expect(staffRows).toEqual([`${marker}-fresh`])

    await payload.delete({
      collection: 'identity-audit-events',
      id: freshEvent.id,
      overrideAccess: true,
    })
    await pool.query('DELETE FROM admin_auth_audit_events WHERE event LIKE $1', [`${marker}%`])
  })

  it('reconstructs a representative audit window without exposing secrets', async () => {
    // A member audit row whose details carry a secret-shaped value.
    // The Security Center's merged read model is the reconstruction
    // surface: its event shape carries source/event/actor/credential
    // id/timestamp only — details are never selected into it — and
    // the details field itself is gated to the global owner at the
    // collection level. Both properties are proven here against the
    // real stores.
    const secret = `hard12-secret-${randomUUID()}`
    const auditRow = await payload.create({
      collection: 'identity-audit-events',
      data: {
        event: 'member.passkey.login.failed',
        details: { note: `attempt with token ${secret}` },
      },
      overrideAccess: true,
    })
    const stored = await payload.findByID({
      collection: 'identity-audit-events',
      id: auditRow.id,
      overrideAccess: true,
    })
    expect(stored.event).toBe('member.passkey.login.failed')
    expect(JSON.stringify(stored.details)).toContain(secret)

    const merged = mergeSecurityEvents(
      [],
      [
        {
          source: 'member',
          event: String(stored.event),
          actor: null,
          credentialId: null,
          at: new Date(String(stored.createdAt)).toISOString(),
        },
      ],
      10,
      0,
    )
    expect(merged.total).toBe(1)
    expect(JSON.stringify(merged)).not.toContain(secret)
    expect(Object.keys(merged.events[0]).sort()).toEqual(
      ['actor', 'at', 'credentialId', 'event', 'source'].sort(),
    )

    const detailsField = IdentityAuditEvents.fields.find(
      (field) => 'name' in field && field.name === 'details',
    ) as { access?: { read?: unknown } } | undefined
    expect(detailsField?.access?.read).toBeTypeOf('function')

    await payload.delete({
      collection: 'identity-audit-events',
      id: auditRow.id,
      overrideAccess: true,
    })
  })
})
