import { NextResponse, type NextRequest } from 'next/server'

import { trustedAdminMutationOrigin } from './modules/operations/request-origin'

/**
 * #66 failure-event writer for origin rejections. The proxy can reach the
 * database (it already resolves the payload instance for site routing
 * below), so a rejected cross-origin admin mutation is recorded in
 * admin_auth_audit_events best-effort: the write is awaited but every
 * failure is swallowed, because the 403 must never depend on the audit
 * store being reachable.
 */
async function recordOriginRejection(request: NextRequest): Promise<void> {
  try {
    const [{ getPayload }, { default: config }] = await Promise.all([
      import('payload'),
      import('@payload-config'),
    ])
    const payload = await getPayload({ config })
    const pool = (
      payload.db as unknown as {
        pool?: {
          query: (text: string, values?: unknown[]) => Promise<unknown>
        }
      }
    ).pool
    await pool?.query(
      `INSERT INTO admin_auth_audit_events (user_id, event, detail) VALUES (NULL, 'origin.rejected', $1)`,
      [JSON.stringify({ method: request.method, path: request.nextUrl.pathname })],
    )
  } catch {
    // Best-effort only: rejection proceeds regardless of audit availability.
  }
}

export async function proxy(request: NextRequest) {
  if (
    !trustedAdminMutationOrigin(request.method, request.headers, process.env.APP_URL ?? request.url)
  ) {
    await recordOriginRejection(request)
    return NextResponse.json(
      { error: 'Cross-origin authenticated mutation is forbidden.' },
      { status: 403 },
    )
  }
  // Resolve database-managed redirects before rendering so all four HTTP codes are exact.
  const path = request.nextUrl.pathname
  if (path.startsWith('/preview/article/') || path.startsWith('/studio/portfolio/preview/')) {
    const response = NextResponse.next()
    response.headers.set('X-Robots-Tag', 'noindex, nofollow')
    response.headers.set('Cache-Control', 'private, no-store')
    response.headers.set('Referrer-Policy', 'no-referrer')
    return response
  }
  // Health probes are exempt from site resolution: /health/live is a
  // static liveness answer and /health/ready runs its own database and
  // migration checks, so neither may depend on the database-backed site
  // lookup below. Without this exemption a database outage (or an
  // unmigrated database during first install) turned both probes into
  // bare 500s before their handlers could answer (RC3-06).
  if (
    !/^\/(api|admin|_next|health)(\/|$)/.test(path) &&
    !/\.(ico|png|jpg|svg|css|js|woff2?)$/.test(path)
  ) {
    const [{ getPayload }, { default: config }, { publicSiteForHost }, { resolveRedirectForSite }] =
      await Promise.all([
        import('payload'),
        import('@payload-config'),
        import('./modules/public/site-scope'),
        import('./modules/public/discovery'),
      ])
    const payload = await getPayload({ config })
    const siteId = await publicSiteForHost(payload, request.headers.get('host'))
    if (siteId) {
      const { resolution } = await resolveRedirectForSite(
        payload,
        siteId,
        path,
        request.nextUrl.search,
      )
      if (resolution && 'target' in resolution)
        return NextResponse.redirect(new URL(resolution.target, request.url), resolution.statusCode)
      if (resolution && 'error' in resolution)
        return new NextResponse('Page not found.', {
          status: 404,
          headers: { 'X-Robots-Tag': 'noindex', 'Cache-Control': 'no-store' },
        })
    }
  }
  return NextResponse.next()
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] }
