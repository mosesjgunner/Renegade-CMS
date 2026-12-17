import config from '@payload-config'
import { getPayload } from 'payload'
import {
  consumeMagicLink,
  csrfCookie,
  issueCsrfToken,
  memberSessionCookie,
  resolveCommunityRegistrationPolicy,
} from '@/modules/identity/member-identity'
import { loadConfig } from '@/modules/core/config'
import { communitySiteForHost } from '@/modules/community/site-scope'
import { recordInviteJoin } from '@/modules/identity/member-invites'
import { validateSignInReturnPath } from '@/modules/identity/sign-in-return'
import { recordBrowserOutcome } from '@/modules/analytics/browser-events'

/**
 * ACQ-01E: a confirmed join counts against an invite only when this
 * registration actually created the member. Existing-member sign-ins
 * and pending approvals count for nothing here.
 */
async function recordJoinIfNew(
  payload: unknown,
  result: {
    memberId: string
    createdMember?: boolean
    pendingApproval?: boolean
    invite?: { tokenHash: string; siteId: string }
  },
) {
  if (!result.createdMember || result.pendingApproval || !result.invite) return
  await recordInviteJoin(payload as never, {
    siteId: result.invite.siteId,
    tokenHash: result.invite.tokenHash,
    memberId: result.memberId,
  }).catch(() => false)
}

/**
 * ACQ-01F: a confirmed new-member join is a trusted signup outcome —
 * the same canonical-outcome emitter forms and checkout already use.
 * Recorded only when this registration actually created the member
 * and the member is active (pending approvals are not joins, and
 * existing-member sign-ins are not signups). The emitter itself is
 * consent-gated: without current analytics consent it records
 * nothing, and the join is simply unmeasured. A measurement failure
 * never fails the sign-in.
 */
async function recordSignupOutcomeIfNew(
  payload: unknown,
  request: Request,
  siteId: string,
  result: { memberId: string; createdMember?: boolean; pendingApproval?: boolean },
) {
  if (!result.createdMember || result.pendingApproval) return
  await recordBrowserOutcome(payload as never, request, siteId, {
    id: result.memberId,
    eventType: 'signup',
    collection: 'members',
  }).catch(() => undefined)
}
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { token?: string }
  const payload = await getPayload({ config })
  const siteId = await communitySiteForHost(payload, request.headers.get('host')).catch(() => null)
  if (!siteId) return Response.json({ error: 'Community site unavailable.' }, { status: 404 })
  const policy = await resolveCommunityRegistrationPolicy(payload as never, siteId)
  const result = await consumeMagicLink(payload as never, body.token ?? '', new Date(), {
    policy,
  })
  if (!result)
    return Response.json({ error: 'This sign-in link is invalid or expired.' }, { status: 400 })
  if (result.pendingApproval)
    return Response.json({
      status: 'pending-approval',
      message: 'Your registration is awaiting staff approval.',
    })
  await recordJoinIfNew(payload, result)
  await recordSignupOutcomeIfNew(payload, request, siteId, result)
  const secure = loadConfig().secureCookies
  const csrfToken = issueCsrfToken()
  return Response.json(
    { status: 'ok', next: validateSignInReturnPath(result.nextPath) ?? '/members/settings' },
    {
      headers: [
        ['set-cookie', memberSessionCookie(result.sessionToken, secure)],
        ['set-cookie', csrfCookie(csrfToken, secure)],
      ],
    },
  )
}

function redirectWithCookies(location: URL, cookies: string[]): Response {
  // Response.redirect() returns a response whose headers are immutable in
  // the Node runtime, so appending Set-Cookie to it throws and the request
  // 500s after the single-use token has already been consumed
  // (RC2-DEBT-18). Build the redirect as a plain mutable Response instead.
  const response = new Response(null, { status: 302, headers: { location: location.href } })
  for (const cookie of cookies) response.headers.append('set-cookie', cookie)
  return response
}

export async function GET(request: Request) {
  const url = new URL(request.url)
  const token = url.searchParams.get('token') ?? ''
  const payload = await getPayload({ config })
  const siteId = await communitySiteForHost(payload, request.headers.get('host')).catch(() => null)
  if (!siteId) return Response.json({ error: 'Community site unavailable.' }, { status: 404 })
  const policy = await resolveCommunityRegistrationPolicy(payload as never, siteId)
  const result = await consumeMagicLink(payload as never, token, new Date(), { policy })
  if (!result) {
    return redirectWithCookies(new URL('/member-auth?error=invalid-token', request.url), [])
  }
  if (result.pendingApproval) {
    return redirectWithCookies(new URL('/member-auth?status=pending-approval', request.url), [])
  }
  await recordJoinIfNew(payload, result)
  await recordSignupOutcomeIfNew(payload, request, siteId, result)
  const secure = loadConfig().secureCookies
  const csrfToken = issueCsrfToken()
  return redirectWithCookies(
    new URL(validateSignInReturnPath(result.nextPath) ?? '/members/settings', request.url),
    [memberSessionCookie(result.sessionToken, secure), csrfCookie(csrfToken, secure)],
  )
}
