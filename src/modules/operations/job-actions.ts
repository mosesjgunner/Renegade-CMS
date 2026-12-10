/* eslint-disable @typescript-eslint/no-explicit-any -- Payload job rows are collection-polymorphic. */

/**
 * HARD-07 F7-6: operator actions on individual payload-jobs — the
 * missing half of dead-letter/manual review. Diagnostics could show a
 * failed job but nothing in production could act on one: the
 * framework's `jobs.cancelByID` and this repo's `runJobByIdOnce` had
 * zero production callers, and no route could requeue a `hasError`
 * job. These two actions back the owner-gated route at
 * `api/operations/jobs/[jobId]`; both audit-log the acting operator
 * and the job id.
 */

export type JobActionOutcome =
  | { ok: true; status: 200; body: Record<string, unknown> }
  | { ok: false; status: number; error: string }

type JobRow = Record<string, any>

async function readJob(payload: any, jobId: string): Promise<JobRow | null> {
  try {
    return (await payload.findByID({
      collection: 'payload-jobs',
      id: jobId,
      depth: 0,
      overrideAccess: true,
    })) as JobRow
  } catch {
    return null
  }
}

function audit(payload: any, event: string, operatorId: string, jobId: string, extra?: object) {
  payload.logger?.info?.({ event, operatorId, jobId, ...extra })
}

const CANCEL_RUNNING_SEMANTICS =
  'The job is running: its in-flight handler is not interrupted. The cancellation wins at the handler\u2019s completion write \u2014 the job lands cancelled, not completed \u2014 and the domain record (delivery, queue item, inbox row) remains the operator\u2019s record of the work.'
const CANCEL_QUEUED_SEMANTICS = 'The job is queued and will never run.'

export async function cancelPayloadJob(
  payload: any,
  jobId: string,
  operatorId: string,
): Promise<JobActionOutcome> {
  const job = await readJob(payload, jobId)
  if (!job) return { ok: false, status: 404, error: 'Job not found.' }
  if (job.completedAt)
    return { ok: false, status: 409, error: 'A completed job cannot be cancelled.' }
  if (job.hasError)
    return {
      ok: false,
      status: 409,
      error: job.error?.cancelled
        ? 'Job is already cancelled.'
        : 'Job is already in a terminal error state; requeue it instead of cancelling.',
    }
  const wasProcessing = job.processing === true
  await payload.jobs.cancelByID({ id: jobId })
  audit(payload, 'operations.job.cancelled', operatorId, jobId, { wasProcessing })
  return {
    ok: true,
    status: 200,
    body: {
      action: 'cancel',
      jobId,
      state: wasProcessing ? 'cancelling' : 'cancelled',
      semantics: wasProcessing ? CANCEL_RUNNING_SEMANTICS : CANCEL_QUEUED_SEMANTICS,
    },
  }
}

export async function requeuePayloadJob(
  payload: any,
  jobId: string,
  operatorId: string,
): Promise<JobActionOutcome> {
  const job = await readJob(payload, jobId)
  if (!job) return { ok: false, status: 404, error: 'Job not found.' }
  if (!job.hasError)
    return {
      ok: false,
      status: 409,
      error: 'Only a failed (hasError) job can be requeued.',
    }
  // A job whose task slug is not registered in the current config
  // would terminal-fail again instantly; the worker deliberately
  // leaves such jobs queued for module re-enable, so refuse here too.
  const registered = new Set<string>([
    ...((payload.config?.jobs?.tasks ?? []) as Array<{ slug: string }>).map((task) => task.slug),
    ...((payload.config?.jobs?.workflows ?? []) as Array<{ slug: string }>).map(
      (workflow) => workflow.slug,
    ),
  ])
  const slug = typeof job.taskSlug === 'string' ? job.taskSlug : ''
  const workflowSlug = typeof job.workflowSlug === 'string' ? job.workflowSlug : ''
  if ((slug && !registered.has(slug)) || (workflowSlug && !registered.has(workflowSlug)))
    return {
      ok: false,
      status: 422,
      error: `Task "${slug || workflowSlug}" is not registered in the current configuration; requeueing would fail immediately. Re-enable its module first.`,
    }
  await payload.update({
    collection: 'payload-jobs',
    id: jobId,
    data: { hasError: false, error: null, processing: false, totalTried: 0, waitUntil: null },
    overrideAccess: true,
  })
  audit(payload, 'operations.job.requeued', operatorId, jobId, { taskSlug: slug || workflowSlug })
  return {
    ok: true,
    status: 200,
    body: {
      action: 'requeue',
      jobId,
      state: 'queued',
      semantics:
        'The job is reset to a fresh claim state (attempts cleared); the next drain of its queue will claim and run it once.',
    },
  }
}
