import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { catalogSiteForHost } from '@/modules/commerce/site-scope'
import { resolveTrackedKey, type VisitSignals } from '@/modules/social/tracked-links'

/**
 * ACQ-01C — the first-party tracked-link resolver (charter §6.3).
 *
 * `/go/<key>` on the customer’s own domain resolves a stored
 * tracked-link key (`trk_…`) or campaign acquisition key (`acq_…`)
 * to the destination stored server-side for THIS site. The caller
 * supplies only the key — never a destination — so the route cannot
 * be an open redirect: any `destination`/`url`/`siteId`-style query
 * parameter is refused outright, mirroring the affiliate redirect’s
 * discipline. Revoked/retired/expired keys answer 410 with a plain
 * same-site explanation; unknown keys answer 404. Countable human
 * visits (GET, no prefetch purpose, no known-bot agent) increment
 * the link’s aggregate counter inside the service; HEAD resolves
 * the same decision without ever counting.
 */
export const dynamic = 'force-dynamic'

const GONE_BODY =
  'This link is no longer available. Visit the site’s home page to find what you were looking for.'

function signals(request: Request, method: string): VisitSignals {
  const headers = request.headers
  return {
    method,
    userAgent: headers.get('user-agent'),
    purpose: headers.get('purpose'),
    secPurpose: headers.get('sec-purpose'),
    secFetchDest: headers.get('sec-fetch-dest'),
  }
}

async function resolve(request: Request, key: string, method: string) {
  if (
    ['destination', 'url', 'target', 'siteId', 'slug'].some((name) =>
      new URL(request.url).searchParams.has(name),
    )
  ) {
    return NextResponse.json(
      { error: 'Only stored, owning-site destinations are supported.' },
      { status: 400 },
    )
  }
  const payload = await getPayload({ config })
  const siteId = await catalogSiteForHost(payload, request.headers.get('host')).catch(() => null)
  if (!siteId) return NextResponse.json({ error: 'Link unavailable.' }, { status: 404 })
  const outcome = await resolveTrackedKey(payload, {
    siteId,
    key,
    signals: signals(request, method),
  })
  if (outcome.action === 'redirect') {
    return NextResponse.redirect(new URL(outcome.location, request.url), {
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
  return NextResponse.json({ error: 'Link unavailable.' }, { status: 404 })
}

export async function GET(request: Request, context: { params: Promise<{ key: string }> }) {
  const { key } = await context.params
  return resolve(request, key, 'GET')
}

export async function HEAD(request: Request, context: { params: Promise<{ key: string }> }) {
  const { key } = await context.params
  return resolve(request, key, 'HEAD')
}
