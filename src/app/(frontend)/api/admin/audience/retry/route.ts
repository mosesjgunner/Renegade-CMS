import config from '@payload-config'
import { getPayload } from 'payload'
import { withExecutionLock } from '@/modules/operations/execution-lock'
import { samePublicOrigin } from '@/modules/public/site-scope'
import { JobsQueueAdmissionError, queueJobGuarded } from '@/modules/operations/job-admission'

export async function POST(request: Request) {
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: request.headers })
  if (!user || !['owner', 'administrator', 'staff'].includes(String(user.role)))
    return Response.json({ error: 'Staff access required.' }, { status: 403 })
  if (!(await samePublicOrigin(payload, request, true)))
    return Response.json({ error: 'Same-origin request required.' }, { status: 403 })
  const body = await request.json().catch(() => ({}))
  const deliveryId = String(body.deliveryId ?? '')
  try {
    return await withExecutionLock(payload, `audience.email:${deliveryId}`, async () => {
      const delivery = await payload.findByID({
        collection: 'email-deliveries',
        id: deliveryId,
        depth: 0,
        overrideAccess: false,
        user,
      })
      const outcome = delivery.outcome as { retryable?: boolean; code?: string } | null
      if (
        !['failed', 'dead-letter'].includes(delivery.status) ||
        !(outcome?.retryable || outcome?.code === 'email_capability_disabled')
      )
        return Response.json({ error: 'This outcome cannot be safely retried.' }, { status: 409 })
      await payload.update({
        collection: 'email-deliveries',
        id: delivery.id,
        data: {
          status: 'queued',
          nextAttemptAt: null,
          leaseUntil: null,
          outcome: { ...outcome, retryAttemptBase: Number(delivery.attempts || 0) },
        },
        overrideAccess: true,
      })
      await queueJobGuarded(payload, {
        task: 'audience-email-delivery',
        input: { deliveryId: String(delivery.id) },
        queue: 'operations',
      })
      return Response.json({ status: 'queued' })
    })
  } catch (error) {
    // CARP-02: an admission refusal is explicit backpressure, not a
    // bad request — surface it as 503 so the operator can retry later.
    if (error instanceof JobsQueueAdmissionError)
      return Response.json({ error: error.message }, { status: 503 })
    return Response.json({ error: 'Delivery unavailable.' }, { status: 400 })
  }
}
