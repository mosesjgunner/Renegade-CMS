import config from '@payload-config'
import { getPayload } from 'payload'

import { enforceAuthRateLimit } from '@/modules/identity/member-identity'
import { beginMemberPasskeyLogin } from '@/modules/identity/member-passkey'
import { audienceClientKey } from '@/modules/audience/public-rate-limit'
import { loadConfig } from '@/modules/core/config'

export async function POST(request: Request) {
  // RC4-12: key on the declared-proxy-posture client key, never the raw
  // first x-forwarded-for entry, which a caller can rotate to dodge the bucket.
  const throttle = enforceAuthRateLimit(`passkey-login:${audienceClientKey(request.headers)}`)
  if (!throttle.allowed) {
    return Response.json(
      { error: 'Too many requests. Try again shortly.' },
      { status: 429, headers: { 'retry-after': String(throttle.retryAfter) } },
    )
  }
  const payload = await getPayload({ config })
  const { challengeToken, options } = await beginMemberPasskeyLogin(
    payload as never,
    loadConfig().appUrl,
  )
  return Response.json({ challengeToken, options })
}
