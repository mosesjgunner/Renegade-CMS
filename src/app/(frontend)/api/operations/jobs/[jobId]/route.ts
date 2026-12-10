import config from '@payload-config'
import { getPayload } from 'payload'

import { isOperator } from '@/modules/operations/diagnostics'
import { cancelPayloadJob, requeuePayloadJob } from '@/modules/operations/job-actions'

export const dynamic = 'force-dynamic'

type RouteContext = { params: Promise<{ jobId: string }> }

/**
 * HARD-07 F7-6: operator actions on a single payload job — cancel a
 * queued/running job, or requeue a dead-lettered (`hasError`) one.
 * Owner-gated like every other operations route (the jobs collection's
 * own access block is owner-only as well). Body: `{ action: 'cancel' |
 * 'requeue' }`. Both actions audit-log the acting operator and job id
 * (see job-actions.ts). No admin-UI work lives here; UX owns
 * presentation.
 */
export async function POST(request: Request, { params }: RouteContext) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!isOperator(auth.user))
    return Response.json({ error: 'Operator access required.' }, { status: 403 })

  const { jobId } = await params
  const body = (await request.json().catch(() => null)) as { action?: unknown } | null
  const action = body?.action
  if (action !== 'cancel' && action !== 'requeue')
    return Response.json(
      { error: 'Body must name an action: "cancel" or "requeue".' },
      { status: 400 },
    )

  const operatorId = String(auth.user?.id ?? '')
  const outcome =
    action === 'cancel'
      ? await cancelPayloadJob(payload as never, jobId, operatorId)
      : await requeuePayloadJob(payload as never, jobId, operatorId)
  if (!outcome.ok) return Response.json({ error: outcome.error }, { status: outcome.status })
  return Response.json(outcome.body, { status: outcome.status })
}
