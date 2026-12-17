import config from '@payload-config'
import { getPayload } from 'payload'
import { confirmDoubleOptIn } from '@/modules/audience/service'
import { recordBrowserOutcome } from '@/modules/analytics/browser-events'

const relationId = (value: unknown): string =>
  typeof value === 'string'
    ? value
    : String((value as { id?: string } | null | undefined)?.id ?? '')

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { token?: string }
  try {
    const payload = await getPayload({ config })
    const subscriber = (await confirmDoubleOptIn(payload, body.token ?? '')) as {
      id?: string
      site?: unknown
    }
    // ACQ-01F: a completed double opt-in is a trusted signup outcome
    // (canonical source: subscribers), recorded through the same
    // consent-gated emitter forms and checkout use. It fires here —
    // at confirmation, never at signup request — and a measurement
    // failure never fails the confirmation.
    const siteId = relationId(subscriber?.site)
    if (subscriber?.id && siteId)
      await recordBrowserOutcome(payload, request, siteId, {
        id: String(subscriber.id),
        eventType: 'signup',
        collection: 'subscribers',
      }).catch(() => undefined)
    return Response.json({ status: 'confirmed' })
  } catch {
    return Response.json(
      { error: 'Confirmation link is invalid or already used.' },
      { status: 400 },
    )
  }
}
