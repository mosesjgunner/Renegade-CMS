import type { CollectionBeforeChangeHook } from 'payload'

/**
 * HARD-07 F7-8: bound payload-jobs admission per queue. Before this
 * hook there was no enqueue-time bound anywhere (~41 direct
 * `payload.jobs.queue` call sites make per-site caps unenforceable);
 * a tenant who can create distinct work could grow a queue's backlog
 * without limit and degrade the appliance by latency instead of by a
 * safe rejection. The jobs collection's create hook is the one seam
 * every queue call — including schedule-created jobs, so a runaway
 * scheduler is bounded too — passes through.
 *
 * Framework seam note (deviation from the original design, verified
 * against the installed framework): on Payload 3.90.2,
 * `payload.jobs.queue` creates the row through the direct DB path and
 * bypasses collection hooks unless `jobs.runHooks` is enabled — and
 * enabling `runHooks` in this tree breaks the runner (claimed jobs
 * never complete; the existing operations-jobs integration suite
 * fails 2/3 with runHooks alone, no custom hook involved). The hook
 * is therefore registered in payload.config but, until that framework
 * interaction is resolved (filed forward in the HARD-07 lane), it
 * fires on direct `payload.create` creates of payload-jobs only, not
 * on the jobs.queue path. The caps, counting rule and rejection
 * semantics below are exactly as designed and unit-tested; the
 * missing piece is purely the framework seam.
 *
 * A job counts as pending while it has no `completedAt` and is not
 * `hasError`; completed and dead-lettered rows are retained evidence
 * (F7-10 prunes them on age) and never block new work. Rejection
 * throws, so it surfaces to the queueing caller as an error — never a
 * silent drop. Domain queue sites that dedupe on an existing active
 * job never reach a create and are unaffected.
 *
 * Index note (design: verify first): the framework jobs collection
 * already indexes `queue` and `completedAt` individually, but has no
 * composite (queue, completedAt) index. Adding one would require a
 * migration, so the count runs on the existing single-field indexes;
 * revisit if the count ever shows up in production query profiles.
 */
export const JOBS_QUEUE_CAPS: Readonly<Record<string, number>> = {
  operations: 20_000,
  media: 5_000,
  'media-heavy': 1_000,
  commerce: 5_000,
  analytics: 1_000,
  // Deliberately tiny: F7-3 makes `default` a should-never-happen
  // queue (no worker profile drains it), so admission there should
  // fail loudly almost immediately.
  default: 100,
}

export function jobsQueueCap(queue: string, env: NodeJS.ProcessEnv = process.env): number {
  const envKey = `JOBS_QUEUE_CAP_${queue.toUpperCase().replace(/-/g, '_')}`
  const raw = env[envKey]
  if (raw) {
    const parsed = Number(raw)
    if (Number.isInteger(parsed) && parsed > 0) return parsed
  }
  return JOBS_QUEUE_CAPS[queue] ?? JOBS_QUEUE_CAPS.default
}

export const jobsQueueAdmissionHook: CollectionBeforeChangeHook = async ({
  collection,
  data,
  operation,
  req,
}) => {
  if (operation !== 'create') return data
  if (collection?.slug && collection.slug !== 'payload-jobs') return data
  const queue =
    typeof (data as { queue?: unknown })?.queue === 'string' && (data as { queue?: string }).queue
      ? (data as { queue: string }).queue
      : 'default'
  const cap = jobsQueueCap(queue)
  const { totalDocs } = await req.payload.count({
    collection: 'payload-jobs',
    where: {
      and: [
        { queue: { equals: queue } },
        { completedAt: { exists: false } },
        { hasError: { not_equals: true } },
      ],
    },
    overrideAccess: true,
  } as never)
  if (totalDocs >= cap)
    throw new Error(
      `Jobs queue "${queue}" is at its admission cap (${cap} pending jobs); refusing to queue more work until the backlog drains.`,
    )
  return data
}
