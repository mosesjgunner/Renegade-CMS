import config from '@payload-config'
import { getPayload } from 'payload'
import {
  clearCsrfCookie,
  clearMemberSessionCookie,
  readMemberSession,
  verifyCsrf,
} from '@/modules/identity/member-identity'
import { loadConfig } from '@/modules/core/config'
import { requestRecentMemberDeletion } from '@/modules/identity/member-deletion-request'

const noStore = { 'cache-control': 'private, no-store' }

/** Request only; operator finalization remains the canonical deletion workflow. */
export async function POST(request: Request) {
  if (!verifyCsrf(request.headers))
    return Response.json(
      { error: 'Missing or invalid CSRF token.' },
      { status: 403, headers: noStore },
    )
  const payload = await getPayload({ config })
  const result = await requestRecentMemberDeletion(payload, readMemberSession(request.headers))
  if (result.status !== 200)
    return Response.json(
      {
        error:
          result.status === 401
            ? 'Authentication required.'
            : result.status === 409
              ? 'Sign in again before requesting deletion.'
              : 'Request unavailable. Try again.',
      },
      { status: result.status, headers: noStore },
    )
  const secure = loadConfig().secureCookies
  return Response.json(
    { status: 'deletion-pending', requestedAt: result.requestedAt },
    {
      headers: [
        ['cache-control', 'private, no-store'],
        ['set-cookie', clearMemberSessionCookie(secure)],
        ['set-cookie', clearCsrfCookie(secure)],
      ],
    },
  )
}
