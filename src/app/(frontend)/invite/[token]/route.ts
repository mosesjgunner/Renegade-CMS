import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { communitySiteForHost } from '@/modules/community/site-scope'
import { resolveMemberInvite } from '@/modules/identity/member-invites'

/**
 * ACQ-01E — member invite resolution (charter §8).
 *
 * `/invite/<token>` on the site's own domain resolves a member's
 * random invite token to the same-site landing path stored on the
 * invite row. The caller supplies only the token — never a
 * destination — so this cannot be an open redirect, and an invite
 * minted on another site (or another install) resolves to nothing
 * here. The visitor lands on real content and can browse without
 * signing up; the invite rides along in the query so the join flow
 * can preserve it, and the banner offers the join explicitly.
 * Revoked/expired invites answer 410; unknown tokens 404, with no
 * distinction that would help enumerate links. Countable human
 * visits increment the aggregate counter inside the service; HEAD
 * never counts and no cookie is set.
 */
export const dynamic = 'force-dynamic'

const GONE_BODY =
  'This invite link is no longer available. You can still browse the site and join from the sign-in page.'

async function resolve(request: Request, token: string, method: string) {
  if (
    ['destination', 'url', 'target', 'siteId', 'next'].some((name) =>
      new URL(request.url).searchParams.has(name),
    )
  ) {
    return NextResponse.json(
      { error: 'Only stored, owning-site destinations are supported.' },
      { status: 400 },
    )
  }
  const payload = await getPayload({ config })
  const siteId = await communitySiteForHost(payload, request.headers.get('host')).catch(() => null)
  if (!siteId) return NextResponse.json({ error: 'Invite unavailable.' }, { status: 404 })
  const outcome = await resolveMemberInvite(payload, {
    siteId,
    token,
    signals: {
      method,
      userAgent: request.headers.get('user-agent'),
      purpose: request.headers.get('purpose') ?? request.headers.get('sec-purpose'),
      secFetchDest: request.headers.get('sec-fetch-dest'),
    },
  })
  if (outcome.action === 'redirect') {
    const location = new URL(outcome.landingPath, request.url)
    location.searchParams.set('invite', token)
    return NextResponse.redirect(location, {
      status: 307,
      headers: { 'Cache-Control': 'private, no-store' },
    })
  }
  if (outcome.action === 'gone') {
    return new NextResponse(GONE_BODY, {
      status: 410,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'private, no-store',
      },
    })
  }
  return NextResponse.json({ error: 'Invite unavailable.' }, { status: 404 })
}

export async function GET(request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params
  return resolve(request, token, 'GET')
}

export async function HEAD(request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params
  return resolve(request, token, 'HEAD')
}
