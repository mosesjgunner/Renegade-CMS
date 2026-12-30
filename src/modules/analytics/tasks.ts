import type { TaskConfig } from 'payload'
import { ANALYTICS_SCHEMA_VERSION, rollupEvents, type FirstPartyEvent } from './contracts'
import { TELEMETRY_METRIC_DEFINITIONS } from './definitions'
import { reportableAnalyticsRows } from './reporting'
import { jobsQueueScheduleGuard } from '../operations/job-admission'

type RetentionTask = {
  input: Record<string, never>
  output: { deleted: number; observedAt: string }
}
/** Deletes only raw events whose collection-time expiry has passed, whose retention
 * mode is 'expire-at', and that carry no retention hold; consent evidence is
 * intentionally excluded. */
export const analyticsRetentionTask: TaskConfig<RetentionTask> = {
  slug: 'analytics-retention-cleanup',
  label: 'Delete expired raw analytics events',
  inputSchema: [],
  outputSchema: [
    { name: 'deleted', type: 'number', required: true },
    { name: 'observedAt', type: 'date', required: true },
  ],
  retries: { attempts: 2, backoff: { delay: 500, type: 'exponential' } },
  concurrency: () => 'analytics.retention',
  schedule: [
    { cron: '17 3 * * *', queue: 'analytics', hooks: { beforeSchedule: jobsQueueScheduleGuard } },
  ],
  handler: async ({ req }) => {
    const observedAt = new Date().toISOString()
    const expired = await req.payload.find({
      collection: 'analytics-events',
      where: {
        and: [
          { retentionExpiresAt: { less_than_equal: observedAt } },
          { retentionMode: { equals: 'expire-at' } },
          { retentionHold: { equals: 'none' } },
        ],
      },
      limit: 500,
      depth: 0,
      overrideAccess: true,
    } as never)
    await Promise.all(
      expired.docs.map((event) =>
        req.payload.delete({
          collection: 'analytics-events',
          id: event.id,
          overrideAccess: true,
        } as never),
      ),
    )
    return { output: { deleted: expired.docs.length, observedAt } }
  },
}
type RollupTask = {
  input: Record<string, never>
  output: { sitesProcessed: number; rollupsWritten: number; observedAt: string }
}

/**
 * RC4-08 (#34): the rollup writer the module registry has always claimed
 * ("rollup aggregation") but no code performed — `analytics-rollups` was
 * never written by anything. For each site, the previous UTC day's
 * consent-reportable events are aggregated with the pure `rollupEvents`
 * contract function and upserted as daily (or goal) grain rows keyed by
 * (site, metric, grain, windowStart), so re-runs correct rather than
 * duplicate. Withdrawal invalidation still deletes a site's rollups;
 * the next run rebuilds them from the then-current consent state.
 */
export const analyticsRollupTask: TaskConfig<RollupTask> = {
  slug: 'analytics-rollup-aggregation',
  label: 'Aggregate daily analytics rollups',
  inputSchema: [],
  outputSchema: [
    { name: 'sitesProcessed', type: 'number', required: true },
    { name: 'rollupsWritten', type: 'number', required: true },
    { name: 'observedAt', type: 'date', required: true },
  ],
  retries: { attempts: 2, backoff: { delay: 500, type: 'exponential' } },
  concurrency: () => 'analytics.rollup',
  schedule: [
    { cron: '41 2 * * *', queue: 'analytics', hooks: { beforeSchedule: jobsQueueScheduleGuard } },
  ],
  handler: async ({ req }) => {
    const observedAt = new Date().toISOString()
    const dayStart = new Date(`${observedAt.slice(0, 10)}T00:00:00.000Z`)
    const windowStart = new Date(dayStart.getTime() - 86_400_000).toISOString()
    const windowEnd = dayStart.toISOString()
    const sites = await req.payload.find({
      collection: 'sites',
      pagination: false,
      limit: 0,
      depth: 0,
      overrideAccess: true,
    } as never)
    let rollupsWritten = 0
    for (const site of sites.docs as Array<{ id: string }>) {
      const siteId = String(site.id)
      const raw = await req.payload.find({
        collection: 'analytics-events',
        where: {
          and: [
            { site: { equals: siteId } },
            { occurredAt: { greater_than_equal: windowStart } },
            { occurredAt: { less_than: windowEnd } },
          ],
        },
        pagination: false,
        limit: 0,
        depth: 0,
        overrideAccess: true,
      } as never)
      const reportable = await reportableAnalyticsRows(
        req.payload,
        siteId,
        raw.docs as unknown as Array<Record<string, unknown>>,
      )
      const events: FirstPartyEvent[] = reportable.map((row) => ({
        id: String(row.eventId ?? row.id),
        eventType: row.eventType as FirstPartyEvent['eventType'],
        occurredAt: String(row.occurredAt),
        receivedAt: String(row.receivedAt ?? row.occurredAt),
        identity: { anonymousId: row.anonymousHash ? String(row.anonymousHash) : undefined },
        context: (row.context as FirstPartyEvent['context']) ?? { siteId },
        consentBasis: 'analytics-consent',
        schemaVersion: ANALYTICS_SCHEMA_VERSION,
        trusted: Boolean(row.trusted),
        dedupeKey: String(row.dedupeKey ?? ''),
        properties: row.properties as FirstPartyEvent['properties'],
      }))
      for (const rollup of rollupEvents(events, windowStart, windowEnd)) {
        const grain = rollup.metric.startsWith('goal:') ? 'goal' : 'daily'
        const definition =
          TELEMETRY_METRIC_DEFINITIONS[rollup.metric]?.definition ??
          `Daily count of ${rollup.metric} events from consent-reportable first-party analytics.`
        const existing = await req.payload.find({
          collection: 'analytics-rollups',
          where: {
            and: [
              { site: { equals: siteId } },
              { metric: { equals: rollup.metric } },
              { grain: { equals: grain } },
              { windowStart: { equals: windowStart } },
            ],
          },
          limit: 1,
          depth: 0,
          overrideAccess: true,
        } as never)
        const data = {
          site: siteId,
          metric: rollup.metric,
          definition,
          grain,
          windowStart,
          windowEnd,
          dimensions: {},
          value: rollup.value,
          uniqueCountMethod: 'dedupeKey-distinct events in window; consent-reportable rows only',
          schemaVersion: ANALYTICS_SCHEMA_VERSION,
          lateEventsIncludedUntil: observedAt,
        }
        if (existing.docs.length)
          await req.payload.update({
            collection: 'analytics-rollups',
            id: (existing.docs[0] as { id: string }).id,
            data: data as never,
            overrideAccess: true,
          })
        else
          await req.payload.create({
            collection: 'analytics-rollups',
            data: data as never,
            overrideAccess: true,
          })
        rollupsWritten += 1
      }
    }
    return { output: { sitesProcessed: sites.docs.length, rollupsWritten, observedAt } }
  },
}
export const analyticsTasks = [analyticsRetentionTask, analyticsRollupTask]

export const ANALYTICS_QUEUE = 'analytics'

/**
 * HARD-07 F7-4: stale-claim recovery for the analytics queue. Both
 * analytics tasks carry fixed singleton concurrency keys
 * (`analytics.retention`, `analytics.rollup`), so a worker killed
 * mid-run strands a `processing=true` row that excludes every daily
 * scheduled successor from Payload's claim query — retention cleanup
 * and rollups would stop permanently and silently. This is the
 * standard reconciler (operations/media pattern): reset with one
 * attempt consumed and exponential `waitUntil`, or `hasError`
 * (`StaleClaimRecoveryExhausted`) at the tasks' declared budget of 2.
 * Both handlers are short batch jobs, so the stale threshold is
 * 15 minutes. Run by the jobs worker inside the analytics drain's
 * lock via runQueueOnce's beforeRun hook.
 */
const ANALYTICS_STALE_CLAIM_MAX_ATTEMPTS = 2 // mirrors both tasks' retries config

export async function recoverStaleAnalyticsJobs(
  payload: {
    find: (...args: never[]) => Promise<{ docs: Record<string, unknown>[] }>
    update: (...args: never[]) => Promise<unknown>
    collections?: Record<string, unknown>
  },
  staleMs = 15 * 60_000,
): Promise<number> {
  if (!payload.collections?.['payload-jobs']) return 0
  const now = Date.now()
  const threshold = new Date(now - staleMs).toISOString()
  const stale = await payload
    .find({
      collection: 'payload-jobs',
      where: {
        and: [
          { queue: { equals: ANALYTICS_QUEUE } },
          { processing: { equals: true } },
          { updatedAt: { less_than_equal: threshold } },
          { completedAt: { exists: false } },
        ],
      },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    } as never)
    .catch(() => null)
  if (!stale) return 0

  let recovered = 0
  for (const job of stale.docs) {
    const totalTried = Number(job.totalTried ?? 0)
    // Payload stores job errors as a JSON object ({ name, message, ... });
    // a plain string fails the field's validation and the update is lost.
    const updated = await payload
      .update({
        collection: 'payload-jobs',
        id: job.id,
        data:
          totalTried >= ANALYTICS_STALE_CLAIM_MAX_ATTEMPTS
            ? {
                processing: false,
                hasError: true,
                error: {
                  name: 'StaleClaimRecoveryExhausted',
                  message:
                    'Analytics job abandoned: the worker died mid-run and the stale-claim recovery budget is exhausted.',
                },
              }
            : {
                processing: false,
                totalTried: totalTried + 1,
                waitUntil: new Date(now + 1_000 * 2 ** totalTried).toISOString(),
              },
        overrideAccess: true,
      } as never)
      .then(() => true)
      .catch(() => false)
    if (updated) recovered++
  }
  return recovered
}
