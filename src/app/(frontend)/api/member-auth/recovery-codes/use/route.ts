import config from '@payload-config'
import { getPayload } from 'payload'

import {
  consumeMemberRecoveryCode,
  csrfCookie,
  enforceAuthRateLimit,
  issueCsrfToken,
  memberSessionCookie,
} from '@/modules/identity/member-identity'
import { audienceClientKey } from '@/modules/audience/public-rate-limit'
import { loadConfig } from '@/modules/core/config'

/**
 * Sign-in recovery: a valid single-use code mints a member session (the
 * service burns the code and revokes the member's other sessions).
 */
export async function POST(request: Request) {
  const throttle = enforceAuthRateLimit(`member-recovery:${audienceClientKey(request.headers)}`)
  if (!throttle.allowed) {
    return Response.json(
      { error: 'Too many requests. Try again shortly.' },
      { status: 429, headers: { 'retry-after': String(throttle.retryAfter) } },
    )
  }
  const body = (await request.json().catch(() => ({}))) as { code?: string }
  if (!body.code) return Response.json({ error: 'A recovery code is required.' }, { status: 400 })
  const payload = await getPayload({ config })
  const result = await consumeMemberRecoveryCode(payload as never, body.code)
  if (!result)
    return Response.json({ error: 'Invalid or already used recovery code.' }, { status: 400 })
  const secure = loadConfig().secureCookies
  const csrfToken = issueCsrfToken()
  return Response.json(
    { status: 'ok' },
    {
      headers: [
        ['set-cookie', memberSessionCookie(result.sessionToken, secure)],
        ['set-cookie', csrfCookie(csrfToken, secure)],
      ],
    },
  )
}
