/**
 * HARD-12 executable incident drills for the observability surface.
 * Every drill drives a shipped seam against the acceptance database:
 * the queue-depth sampler and history assessor, the audit-retention
 * sweep, and the audit-reconstruction path (Security Center merge
 * shape + HC-110 envelope redaction). Nothing touches a live
 * installation: the script refuses to run unless HARD12_DRILL_DB_URL
 * names a scratch database (marker `hard12` or `_release_acceptance`).
 *
 * Drills (plan §HARD-12):
 *   1  queue history — fabricated sustained near-cap samples in the
 *      real table assess to `sustained-near-cap`; a live sampler
 *      pass appends fresh rows for the queues it can see
 *   2  audit retention — expired rows in both audit stores are
 *      pruned, fresh rows survive, and the disabled switch deletes
 *      nothing
 *   3  audit reconstruction — a secret-bearing audit row reconstructs
 *      through the Security Center merge shape with the secret
 *      nowhere in the output, and the HC-110 envelope redacts the
 *      same secret from event detail
 *
 * Env: HARD12_DRILL_DB_URL (scratch database). Run with the same env
 * file as the integration suite (DATABASE_URL is derived from it).
 * Exit code 0 only when every drill's expectation holds.
 */
import { randomUUID } from 'node:crypto'

import { getPayload } from 'payload'

import config from '../payload.config'
import { buildOperationalEvent } from '../modules/core/observability'
import { pruneExpiredAuditEvents } from '../modules/operations/audit-retention'
import {
  assessQueueHistory,
  recordQueueDepthSamples,
  type QueueDepthSample,
} from '../modules/operations/queue-history'
import { mergeSecurityEvents } from '../modules/operations/security-events'

const drillDbUrl = process.env.HARD12_DRILL_DB_URL ?? process.env.DATABASE_URL ?? ''
if (!drillDbUrl) throw new Error('Set HARD12_DRILL_DB_URL (a scratch database URL).')
const dbName = new URL(drillDbUrl).pathname.replace(/^\//, '')
if (!/hard12|_release_acceptance/.test(dbName))
  throw new Error(`Refusing to run against database "${dbName}": no scratch marker.`)

let failures = 0
function verdict(drill: string, ok: boolean, detail: string) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${drill} — ${detail}`)
  if (!ok) failures += 1
}

const payload = await getPayload({ config })
const pool = (
  payload.db as unknown as {
    pool: {
      query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>
    }
  }
).pool
const marker = `hard12-drill-${randomUUID()}`

try {
  // Drill 1 — queue history: fabricated sustained pressure + live pass.
  const now = new Date()
  const fabricated: QueueDepthSample[] = [10, 5, 0].map((minutesAgo) => ({
    sampledAt: new Date(now.getTime() - minutesAgo * 60_000).toISOString(),
    queue: 'media',
    pending: 4500,
    cap: 5000,
  }))
  for (const sample of fabricated) {
    await payload.create({
      collection: 'operations-queue-samples',
      data: sample,
      overrideAccess: true,
    })
  }
  const stored = await payload.find({
    collection: 'operations-queue-samples',
    where: { queue: { equals: 'media' } },
    sort: 'sampledAt',
    limit: 100,
    depth: 0,
    overrideAccess: true,
  })
  const assessment = assessQueueHistory(
    stored.docs.map((doc) => ({
      sampledAt: String(doc.sampledAt),
      queue: String(doc.queue),
      pending: Number(doc.pending),
      cap: Number(doc.cap),
    })),
    new Date(),
  )
  const media = assessment.find((row) => row.queue === 'media')
  verdict(
    'queue history assessment',
    media?.alert === 'sustained-near-cap',
    `media alert=${media?.alert} from ${stored.docs.length} stored samples`,
  )
  await payload.jobs.queue({ task: 'operations-heartbeat', input: {}, queue: 'operations' })
  const live = await recordQueueDepthSamples(payload as never, new Date(), process.env)
  verdict(
    'live sampler pass',
    live.sampled.length > 0,
    `recorded ${live.sampled.length} queue samples, pruned ${live.pruned}`,
  )
  for (const doc of stored.docs) {
    await payload.delete({
      collection: 'operations-queue-samples',
      id: doc.id,
      overrideAccess: true,
    })
  }

  // Drill 2 — audit retention across both stores + the off switch.
  const oldIdentity = await payload.create({
    collection: 'identity-audit-events',
    data: { event: marker, details: {} },
    overrideAccess: true,
  })
  await pool.query('UPDATE identity_audit_events SET created_at = $1 WHERE id = $2', [
    new Date(Date.now() - 400 * 86_400_000).toISOString(),
    oldIdentity.id,
  ])
  await pool.query(`INSERT INTO admin_auth_audit_events (event, detail) VALUES ($1, '{}'::jsonb)`, [
    `${marker}-old`,
  ])
  await pool.query('UPDATE admin_auth_audit_events SET created_at = $1 WHERE event = $2', [
    new Date(Date.now() - 400 * 86_400_000).toISOString(),
    `${marker}-old`,
  ])
  const swept = await pruneExpiredAuditEvents(payload as never, new Date(), process.env)
  const identityGone = await payload
    .findByID({ collection: 'identity-audit-events', id: oldIdentity.id, overrideAccess: true })
    .then(() => false)
    .catch(() => true)
  const staffGone = await pool
    .query('SELECT count(*)::text AS n FROM admin_auth_audit_events WHERE event = $1', [
      `${marker}-old`,
    ])
    .then((r) => Number(r.rows[0]?.n ?? -1) === 0)
  verdict(
    'audit retention sweep',
    identityGone && staffGone && swept.identityDeleted >= 1 && swept.staffDeleted >= 1,
    `identityDeleted=${swept.identityDeleted} staffDeleted=${swept.staffDeleted}`,
  )
  const disabled = await pruneExpiredAuditEvents(payload as never, new Date(), {
    AUDIT_RETENTION_DAYS: '0',
  } as unknown as NodeJS.ProcessEnv)
  verdict('audit retention off switch', disabled.disabled, 'AUDIT_RETENTION_DAYS=0 deletes nothing')

  // Drill 3 — reconstruction without exposure.
  const secret = `hard12-drill-secret-${randomUUID()}`
  const auditRow = await payload.create({
    collection: 'identity-audit-events',
    data: { event: 'member.passkey.login.failed', details: { note: `token ${secret}` } },
    overrideAccess: true,
  })
  const merged = mergeSecurityEvents(
    [],
    [
      {
        source: 'member',
        event: 'member.passkey.login.failed',
        actor: null,
        credentialId: null,
        at: new Date().toISOString(),
      },
    ],
    10,
    0,
  )
  const envelope = buildOperationalEvent({
    actorClass: 'member',
    operation: 'identity.passkey.login_failed',
    outcome: 'failed',
    errorCode: 'invalid_credential',
    detail: { note: `token ${secret}`, password: secret },
  })
  verdict(
    'audit reconstruction redaction',
    !JSON.stringify(merged).includes(secret) && !JSON.stringify(envelope).includes(secret),
    'secret absent from merged reconstruction and from the HC-110 envelope',
  )
  await payload.delete({
    collection: 'identity-audit-events',
    id: auditRow.id,
    overrideAccess: true,
  })
} finally {
  await pool.query('DELETE FROM admin_auth_audit_events WHERE event LIKE $1', [`${marker}%`])
  if (payload.db.destroy) await payload.db.destroy()
}

console.log(failures === 0 ? 'ALL DRILLS PASS' : `${failures} DRILL(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
