import config from '@payload-config'
import { getPayload } from 'payload'

import { enforceAuthRateLimit } from '@/modules/identity/member-identity'
import { beginMemberPasskeyLogin } from '@/modules/identity/member-passkey'
import { audienceClientKey } from '@/modules/audience/public-rate-limit'
import { loadConfig } from '@/modules/core/config'

export async function POST(request: Request) {
  const payload = await getPayload({ config })
  // RC4-12: key on the declared-proxy-posture client key, never the raw
  // first x-forwarded-for entry, which a caller can rotate to dodge the bucket.
  // HARD-02: the limiter is database-backed and fails closed.
  const throttle = await enforceAuthRateLimit(
    payload,
    `passkey-login:${audienceClientKey(request.headers)}`,
  )
  if (!throttle.allowed) {
    return Response.json(
      { error: 'Too many requests. Try again shortly.' },
      { status: 429, headers: { 'retry-after': String(throttle.retryAfter) } },
    )
  }
  const { challengeToken, options } = await beginMemberPasskeyLogin(
    payload as never,
    loadConfig().appUrl,
  )
  return Response.json({ challengeToken, options })
}
