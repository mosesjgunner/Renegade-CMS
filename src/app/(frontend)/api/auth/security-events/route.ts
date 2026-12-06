import config from '@payload-config'
import { getPayload } from 'payload'

import { loadConfig } from '@/modules/core/config'
import { getSecurityCenterData } from '@/modules/operations/security-events'

/**
 * Owner-only Security Center read API (#66): merged staff + member security
 * events (newest first, paginated) plus the status header counts the
 * warning derivation consumes.
 */
export async function GET(request: Request) {
  try {
    const url = new URL(request.url)
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') ?? 50) || 50))
    const offset = Math.min(10_000, Math.max(0, Number(url.searchParams.get('offset') ?? 0) || 0))
    const payload = await getPayload({ config })
    const data = await getSecurityCenterData(payload, loadConfig().payloadSecret, request.headers, {
      limit,
      offset,
    })
    return Response.json(data)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Security events are unavailable.'
    const status =
      message === 'Sign in is required.' || message === 'Your session has expired.'
        ? 401
        : message.startsWith('Only the installation owner')
          ? 403
          : 500
    return Response.json(
      { error: status === 500 ? 'Security events are unavailable.' : message },
      { status },
    )
  }
}
