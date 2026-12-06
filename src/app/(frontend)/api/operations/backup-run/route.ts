import config from '@payload-config'
import { getPayload } from 'payload'
import {
  OPERATIONAL_BACKUP_TASK_SLUG,
  latestBackupJobStatus,
} from '@/modules/operations/backup-job'
import { isOperator } from '@/modules/operations/diagnostics'

export const dynamic = 'force-dynamic'

/**
 * RC4-13: owner-authorized operational backup runs.
 *
 * POST enqueues the `operations-backup` job (single-flight under the
 * advisory execution lock in the task handler); if a backup is already
 * queued or running, the request is coalesced onto that job instead of
 * starting a second one. GET reports the latest job's real state from
 * the jobs store. Restore stays CLI/operator-only — there is no
 * in-product restore execution here or anywhere else.
 */
export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!isOperator(auth.user))
    return Response.json({ error: 'Operator access required.' }, { status: 403 })
  return Response.json({ backupRun: await latestBackupJobStatus(payload) })
}

export async function POST(request: Request) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!isOperator(auth.user))
    return Response.json({ error: 'Operator access required.' }, { status: 403 })

  const current = await latestBackupJobStatus(payload)
  if (current.state === 'queued' || current.state === 'running') {
    return Response.json({ backupRun: current, coalesced: true }, { status: 200 })
  }
  const job = await payload.jobs.queue({
    task: OPERATIONAL_BACKUP_TASK_SLUG,
    input: {},
    queue: 'operations',
  } as never)
  return Response.json(
    {
      backupRun: {
        state: 'queued',
        jobId: String(job.id),
        queuedAt: new Date().toISOString(),
        completedAt: null,
        backupRoot: null,
        message: null,
      },
      coalesced: false,
    },
    { status: 202 },
  )
}
