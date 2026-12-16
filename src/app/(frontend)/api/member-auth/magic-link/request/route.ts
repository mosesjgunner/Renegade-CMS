import { resolveSiteSettings } from '@/modules/core/site-settings'
import config from '@payload-config'
import { getPayload } from 'payload'
import {
  digest,
  enforceAuthRateLimit,
  issueMagicLink,
  MAGIC_LINK_TTL_MS,
} from '@/modules/identity/member-identity'
import { loadConfig } from '@/modules/core/config'
import { audienceClientKey } from '@/modules/audience/public-rate-limit'
import { boundaryFrom } from '@/modules/email/delivery'
import { communitySiteForHost } from '@/modules/community/site-scope'
import { dispatchEmailIntent, enqueueEmailIntent } from '@/modules/email/outbox'
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    email?: string
    invite?: string
    next?: string
  }
  const payload = await getPayload({ config })
  // RC4-12: declared-proxy-posture client key; raw x-forwarded-for is spoofable.
  // HARD-02: the throttle is database-backed (shared across processes) and
  // fails closed when the pool is unavailable.
  const throttle = await enforceAuthRateLimit(payload, audienceClientKey(request.headers))
  if (!throttle.allowed) {
    return Response.json(
      { status: 'Too many requests. Try again shortly.' },
      { status: 429, headers: { 'retry-after': String(throttle.retryAfter) } },
    )
  }
  const siteId = await communitySiteForHost(payload, request.headers.get('host')).catch(() => null)
  const result = await issueMagicLink(payload as never, body.email ?? '', new Date(), {
    inviteToken: typeof body.invite === 'string' ? body.invite : undefined,
    siteId: siteId ?? undefined,
    nextPath: typeof body.next === 'string' ? body.next : undefined,
  })
  const runtime = loadConfig()
  const accountFrom = boundaryFrom('account', runtime)
  if (result.token && accountFrom) {
    const url = new URL('/member-auth/verify', runtime.appUrl)
    url.searchParams.set('token', result.token)
    try {
      // RC3-EMAIL-01: the sign-in email is a durable intent BEFORE the
      // response is sent. A failed or interrupted send is recovered by the
      // account outbox sweep and stays operator-visible; the adapter result
      // is never discarded again.
      const intent = await enqueueEmailIntent(payload as never, {
        purpose: 'member-sign-in',
        recipientEmail: body.email?.trim() ?? '',
        subject: `Your ${(await resolveSiteSettings(payload)).siteName} member sign-in link`,
        payload: {
          text: `Use this sign-in link to sign in: ${url.toString()}\n\nThe link works once and expires after 15 minutes. If it has expired or was already used, request a new one.`,
        },
        idempotencyKey: `member-link:${result.token.slice(0, 12)}`,
        expiresAt: new Date(Date.now() + MAGIC_LINK_TTL_MS),
        fromIdentity: accountFrom,
      })
      await dispatchEmailIntent(payload as never, String(intent.id), runtime).catch(() => 'unknown')
    } catch {
      // Compensating action (EMAIL_CONTRACTS §2): if the intent could not be
      // made durable, revoke the just-issued token rather than leave a
      // success-shaped response pointing at mail that can never be recovered.
      const orphan = await payload.find({
        collection: 'identity-tokens',
        where: { tokenHash: { equals: digest(result.token) } },
        limit: 1,
        overrideAccess: true,
      })
      if (orphan.docs[0]) {
        await payload.delete({
          collection: 'identity-tokens',
          id: String(orphan.docs[0].id),
          overrideAccess: true,
        })
      }
    }
  }
  // Delivery is intentionally capability-gated. Tokens are never returned outside test mode.
  return Response.json({
    status: 'If an eligible address can receive mail, a sign-in link will arrive.',
    testToken: process.env.NODE_ENV === 'test' ? result.token : undefined,
  })
}
