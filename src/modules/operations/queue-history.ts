import { assessQueueDepths, jobsQueueCap } from './job-admission'

/**
 * HARD-12 / HC-111: queue-depth history — the follow-up HARD-11 filed
 * forward when HC-103 shipped point-in-time depth only.
 *
 * A scheduled sampler (`operations-queue-depth-sample`, every five
 * minutes) records one row per queue in `operations-queue-samples`
 * using exactly the pending definition the admission hook judges
 * (no completedAt, not hasError). This module holds the pure
 * assessment both operator surfaces share: `status:operational`
 * reads the table over SQL, the in-app diagnostics read it through
 * Payload, and both feed rows through `assessQueueHistory`.
 *
 * Alert model (deliberately small, no invented thresholds):
 * - `at-cap`: the latest sample is at or beyond the queue's cap —
 *   admission is already rejecting new work.
 * - `sustained-near-cap`: the latest SUSTAINED_NEAR_CAP_SAMPLES
 *   consecutive samples are all near-cap — the backlog is not
 *   draining, it is parked at the wall.
 * - `near-cap`: the latest sample is near-cap but the sustained
 *   condition does not hold yet.
 */

export type QueueDepthSample = {
  sampledAt: string
  queue: string
  pending: number
  cap: number
}

export const SUSTAINED_NEAR_CAP_SAMPLES = 3

export type QueueHistoryAssessment = {
  queue: string
  cap: number
  latestPending: number | null
  latestSampledAt: string | null
  sampleCount: number
  maxPendingLastHour: number | null
  maxPendingLastDay: number | null
  nearCap: boolean
  alert: 'none' | 'near-cap' | 'sustained-near-cap' | 'at-cap'
}

export function assessQueueHistory(
  samples: readonly QueueDepthSample[],
  now: Date,
  env: Readonly<Record<string, string | undefined>> = process.env,
): QueueHistoryAssessment[] {
  const byQueue = new Map<string, QueueDepthSample[]>()
  for (const sample of samples) {
    const rows = byQueue.get(sample.queue) ?? []
    rows.push(sample)
    byQueue.set(sample.queue, rows)
  }
  const hourAgo = now.getTime() - 3_600_000
  const dayAgo = now.getTime() - 86_400_000
  const assessments: QueueHistoryAssessment[] = []
  for (const [queue, rows] of byQueue) {
    const sorted = [...rows].sort((a, b) => (a.sampledAt < b.sampledAt ? -1 : 1))
    const latest = sorted[sorted.length - 1]
    const cap = latest?.cap ?? jobsQueueCap(queue, env as NodeJS.ProcessEnv)
    const assessed = assessQueueDepths([{ queue, pending: latest?.pending ?? 0 }], env)
    const nearCap = assessed[0]?.nearCap ?? false
    const recent = sorted.slice(-SUSTAINED_NEAR_CAP_SAMPLES)
    const sustained =
      recent.length >= SUSTAINED_NEAR_CAP_SAMPLES &&
      recent.every((row) => {
        const check = assessQueueDepths([{ queue, pending: row.pending }], env)
        return check[0]?.nearCap ?? false
      })
    const maxSince = (since: number): number | null => {
      const inWindow = sorted.filter((row) => Date.parse(row.sampledAt) >= since)
      return inWindow.length ? Math.max(...inWindow.map((row) => row.pending)) : null
    }
    assessments.push({
      queue,
      cap,
      latestPending: latest?.pending ?? null,
      latestSampledAt: latest?.sampledAt ?? null,
      sampleCount: sorted.length,
      maxPendingLastHour: maxSince(hourAgo),
      maxPendingLastDay: maxSince(dayAgo),
      nearCap,
      alert:
        latest != null && latest.pending >= cap
          ? 'at-cap'
          : sustained
            ? 'sustained-near-cap'
            : nearCap
              ? 'near-cap'
              : 'none',
    })
  }
  return assessments.sort((a, b) => a.queue.localeCompare(b.queue))
}

/** Parse `sampledAt|queue|pending|cap` lines (psql -At) for the status probe. */
export function parseQueueSampleRows(text: string): QueueDepthSample[] {
  const rows: QueueDepthSample[] = []
  for (const line of text.split(/\r?\n/)) {
    const match = /^([^|]+)\|([^|]+)\|(\d+)\|(\d+)$/.exec(line.trim())
    if (match) {
      rows.push({
        sampledAt: new Date(match[1]).toISOString(),
        queue: match[2],
        pending: Number(match[3]),
        cap: Number(match[4]),
      })
    }
  }
  return rows
}

type SqlPool = {
  query: <T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ) => Promise<{ rowCount?: number | null; rows: T[] }>
}

type SamplerPayload = {
  create: (...args: never[]) => Promise<unknown>
  delete: (...args: never[]) => Promise<unknown>
  find: (...args: never[]) => Promise<{ docs: Record<string, unknown>[] }>
  db?: { pool?: SqlPool }
  collections?: Record<string, unknown>
}

export const QUEUE_SAMPLE_RETENTION_DEFAULT_DAYS = 7

const sampleRetentionDays = (env: NodeJS.ProcessEnv = process.env): number => {
  const parsed = Number(env.QUEUE_SAMPLE_RETENTION_DAYS)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : QUEUE_SAMPLE_RETENTION_DEFAULT_DAYS
}

/**
 * One sampler pass: read live depths (the HC-103 pending definition),
 * append one sample row per queue, then prune samples past the
 * retention window in bounded batches. Returns what was recorded so
 * the caller can log it through the HC-110 envelope.
 */
export async function recordQueueDepthSamples(
  payload: SamplerPayload,
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ sampled: QueueDepthSample[]; pruned: number }> {
  if (!payload.collections?.['operations-queue-samples']) return { sampled: [], pruned: 0 }
  const pool = payload.db?.pool
  if (!pool) throw new Error('PostgreSQL is unavailable.')
  const result = await pool.query<{ queue: string; pending: string }>(
    `SELECT queue, count(*)::text AS pending FROM payload_jobs
     WHERE completed_at IS NULL AND has_error = false
     GROUP BY queue ORDER BY queue`,
  )
  const assessed = assessQueueDepths(
    result.rows.map((row) => ({ queue: row.queue, pending: Number(row.pending) })),
    env,
  )
  const sampled: QueueDepthSample[] = []
  for (const depth of assessed) {
    const sample: QueueDepthSample = {
      sampledAt: now.toISOString(),
      queue: depth.queue,
      pending: depth.pending,
      cap: depth.cap,
    }
    await payload.create({
      collection: 'operations-queue-samples',
      data: sample,
      overrideAccess: true,
    } as never)
    sampled.push(sample)
  }
  const cutoff = new Date(now.getTime() - sampleRetentionDays(env) * 86_400_000).toISOString()
  let pruned = 0
  for (let batch = 0; batch < 20; batch++) {
    const stale = await payload
      .find({
        collection: 'operations-queue-samples',
        where: { sampledAt: { less_than: cutoff } },
        limit: 500,
        depth: 0,
        overrideAccess: true,
      } as never)
      .catch(() => null)
    if (!stale || stale.docs.length === 0) break
    for (const doc of stale.docs) {
      const removed = await payload
        .delete({
          collection: 'operations-queue-samples',
          id: doc.id,
          overrideAccess: true,
        } as never)
        .then(() => true)
        .catch(() => false)
      if (removed) pruned++
    }
    if (stale.docs.length < 500) break
  }
  return { sampled, pruned }
}
