import config from '@payload-config'
import { getPayload } from 'payload'
import type { AuthenticationResponseJSON } from '@simplewebauthn/server'

import {
  csrfCookie,
  enforceAuthRateLimit,
  issueCsrfToken,
  memberSessionCookie,
} from '@/modules/identity/member-identity'
import { MemberPasskeyError, completeMemberPasskeyLogin } from '@/modules/identity/member-passkey'
import { audienceClientKey } from '@/modules/audience/public-rate-limit'
import { loadConfig } from '@/modules/core/config'

export async function POST(request: Request) {
  const payload = await getPayload({ config })
  // RC4-12: completion was the unthrottled half of passkey login; throttle it
  // with the same member-auth limiter and declared-proxy-posture client key.
  // HARD-02: the limiter is database-backed and fails closed.
  const throttle = await enforceAuthRateLimit(
    payload,
    `passkey-login-complete:${audienceClientKey(request.headers)}`,
  )
  if (!throttle.allowed) {
    return Response.json(
      { error: 'Too many requests. Try again shortly.' },
      { status: 429, headers: { 'retry-after': String(throttle.retryAfter) } },
    )
  }
  const body = (await request.json().catch(() => ({}))) as {
    challengeToken?: string
    credential?: AuthenticationResponseJSON
  }
  if (!body.challengeToken || !body.credential)
    return Response.json({ error: 'A passkey sign-in challenge is required.' }, { status: 400 })
  try {
    const result = await completeMemberPasskeyLogin(payload as never, {
      challengeToken: body.challengeToken,
      credential: body.credential,
      appUrl: loadConfig().appUrl,
    })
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
  } catch (error) {
    return Response.json(
      { error: error instanceof MemberPasskeyError ? error.message : 'Passkey sign-in failed.' },
      { status: 400 },
    )
  }
}
