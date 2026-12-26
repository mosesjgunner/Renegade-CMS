import config from '@payload-config'
import { getPayload, type Payload } from 'payload'
import { NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { discoverThemes } from '@/modules/presentation/packages'
import { preflightSiteCompatibility } from '@/modules/presentation/compatibility'
import {
  changeTheme,
  createThemePreview,
  readThemeState,
  themePool,
} from '@/modules/presentation/lifecycle'
import { themes } from '@/modules/presentation/registry'
import { tokenDefaults } from '@/modules/presentation/tokens'
import { readBoundedText } from '@/modules/core/external-boundary'
import {
  inspectThemeReferences,
  MAX_THEME_REFERENCE_BYTES,
  MAX_THEME_REFERENCE_QUERY,
} from '@/modules/packages/theme-references'
import { publicSiteForHost, samePublicOrigin } from '@/modules/public/site-scope'
import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
function readCookie(headers: Headers, name: string): string | undefined {
  const cookieHeader = headers.get('cookie')
  if (!cookieHeader) return undefined
  const match = cookieHeader
    .split(';')
    .map((c) => c.trim().split('='))
    .find(([k]) => k === name)
  return match?.[1] ? decodeURIComponent(match[1]) : undefined
}

export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: request.headers })
  if (user?.role !== 'owner')
    return NextResponse.json({ error: 'Owner access is required.' }, { status: 403 })
  const grant = await resolveOperatorGrantContext(payload, user)
  if (!grant.authorized) return NextResponse.json({ error: 'Site access denied.' }, { status: 403 })
  const sites = await payload.find({
    collection: 'sites',
    where: grant.isGlobalOwner ? undefined : { id: { in: grant.authorizedSiteIds } },
    limit: 100,
    depth: 0,
    overrideAccess: false,
    user,
  })
  const cookieSite = readCookie(request.headers, 'renegade-active-site')
  const requestedSite = new URL(request.url).searchParams.get('site')
  if (requestedSite && !sites.docs.some((s) => s.id === requestedSite))
    return NextResponse.json({ error: 'Site access denied.' }, { status: 403 })
  const site =
    (requestedSite && sites.docs.some((s) => s.id === requestedSite) ? requestedSite : undefined) ??
    (cookieSite && sites.docs.some((s) => s.id === cookieSite) ? cookieSite : undefined) ??
    sites.docs[0]?.id
  if (!site || !sites.docs.some((s) => s.id === site))
    return NextResponse.json({ error: 'Select an available site.' }, { status: 400 })
  const installed = await discoverThemes()
  return NextResponse.json(
    {
      site,
      sites: sites.docs.map((s) => ({ id: s.id, name: s.name })),
      state: await readThemeState(themePool(payload), site),
      installed: installed.map((p) => ({
        ...p,
        capabilities: p.package ? themes[p.package.renderer].capabilities : [],
      })),
      tokenDefaults,
    },
    { headers: { 'Cache-Control': 'private, no-store' } },
  )
}
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })

/** Local metadata inspection through the existing theme management route. */
async function inspectReferences(
  payload: Payload,
  user: NonNullable<Awaited<ReturnType<Payload['auth']>>['user']>,
  request: Request,
) {
  if (!(await samePublicOrigin(payload, request, true)))
    return json({ error: 'Theme reference access denied.' }, 403)
  const { searchParams } = new URL(request.url)
  const siteId = searchParams.get('site')
  const query = searchParams.get('query') ?? ''
  const grant = await resolveOperatorGrantContext(payload, user)
  if (!siteId || !grant.authorized || !grant.authorizedSiteIds.includes(siteId))
    return json({ error: 'Site access denied.' }, 403)
  const site = await payload
    .findByID({ collection: 'sites', id: siteId, overrideAccess: false, user, depth: 0 })
    .catch(() => null)
  if (!site) return json({ error: 'Site access denied.' }, 403)
  if (query.length > MAX_THEME_REFERENCE_QUERY)
    return json({ error: 'Search must be at most 100 characters.' }, 400)
  if (Number(request.headers.get('content-length') ?? 0) > MAX_THEME_REFERENCE_BYTES)
    return json({ error: 'Directory JSON exceeds 1 MiB.' }, 413)
  let source: string | null
  try {
    source = await readBoundedText(request, MAX_THEME_REFERENCE_BYTES)
  } catch {
    return json({ error: 'Directory JSON exceeds 1 MiB or could not be read.' }, 413)
  }
  if (!source) return json({ error: 'Choose a local directory JSON file.' }, 400)
  try {
    return json(inspectThemeReferences(source, query))
  } catch (error) {
    return json(
      {
        error:
          error instanceof SyntaxError
            ? 'Invalid directory JSON.'
            : error instanceof Error
              ? error.message
              : 'Invalid directory metadata.',
      },
      422,
    )
  }
}

export async function POST(request: Request) {
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: request.headers })
  if (user?.role !== 'owner')
    return NextResponse.json({ error: 'Owner access is required.' }, { status: 403 })
  if (new URL(request.url).searchParams.get('mode') === 'inspect-references')
    return inspectReferences(payload, user, request)
  // Next may use its internal hostname in request.url behind the standalone server.
  const publicURL = new URL(request.url)
  publicURL.host = request.headers.get('host') ?? publicURL.host
  if (request.headers.get('origin') !== publicURL.origin)
    return NextResponse.json({ error: 'Same-origin request required.' }, { status: 403 })
  try {
    let text: string | null
    try {
      text = await readBoundedText(request, 65_536)
    } catch {
      throw new Error('Theme request is too large or could not be read.')
    }
    if (!text) throw new Error('Select a theme operation.')
    const body = JSON.parse(text)
    if (
      !['draft', 'activate', 'rollback', 'preview', 'end-preview'].includes(body.action) ||
      typeof body.site !== 'string' ||
      !Number.isSafeInteger(body.revision)
    )
      throw new Error('Select a site and refresh its current revision.')
    const grant = await resolveOperatorGrantContext(payload, user)
    if (!grant.authorized || !grant.authorizedSiteIds.includes(body.site))
      return NextResponse.json({ error: 'Site access denied.' }, { status: 403 })
    await payload.findByID({ collection: 'sites', id: body.site, overrideAccess: false, user })
    const pool = themePool(payload)
    if (body.action === 'activate' || body.action === 'rollback') {
      const current = await readThemeState(pool, body.site)
      const candidate = body.action === 'activate' ? current.draft : current.previous
      if (!candidate || current.revision !== body.revision)
        throw new Error('Theme candidate changed or is missing. Refresh before retrying.')
      // Site compatibility preflight (S2-09): inventory the site's actual
      // published output against the candidate before any render probe.
      // A candidate that cannot render required domain content is refused
      // with the affected records named; warnings ride along visibly.
      const compatibility = await preflightSiteCompatibility(
        payload,
        body.site,
        candidate,
        await discoverThemes(),
      )
      if (compatibility.blockers.length)
        return NextResponse.json(
          {
            error:
              'Theme candidate cannot render required published content on this site. Resolve the blocked records or choose another theme.',
            compatibility,
          },
          { status: 409, headers: { 'Cache-Control': 'private, no-store' } },
        )
      const publicSite = await publicSiteForHost(payload, request.headers.get('host'))
      if (publicSite !== body.site)
        throw new Error(
          'Open Theme Studio on the selected site public host before activating or rolling back. Render preflight requires that site.',
        )
      {
        const probe = await createThemePreview(
          pool,
          body.site,
          String(user.id),
          body.revision,
          body.action === 'rollback' ? 'previous' : 'draft',
        )
        const authCookies = (request.headers.get('cookie') ?? '')
          .split(';')
          .filter((cookie) => !cookie.trim().startsWith('presentation-preview='))
          .join(';')
        try {
          const content = await payload.find({
            collection: 'content',
            where: {
              and: [
                { site: { equals: body.site } },
                { status: { in: ['published', 'updated'] } },
                { contentType: { in: ['page', 'article'] } },
              ],
            },
            limit: 2,
            depth: 0,
            overrideAccess: true,
          })
          const paths = [
            '/',
            '/articles',
            '/search',
            ...content.docs
              .map((doc) => doc.canonicalPath)
              .filter(
                (p): p is string =>
                  typeof p === 'string' && p.startsWith('/') && !p.startsWith('//'),
              ),
          ]
          for (const path of new Set(paths)) {
            const rendered = await fetch(new URL(path, publicURL), {
              headers: { cookie: `${authCookies}; presentation-preview=${probe}` },
              cache: 'no-store',
              redirect: 'manual',
              signal: AbortSignal.timeout(30000),
            })
            const html = await rendered.text()
            if (
              !rendered.ok ||
              !html.includes(`data-theme="${candidate.id}"`) ||
              !html.includes(`data-theme-version="${candidate.version}"`)
            )
              throw new Error(
                'Render preflight failed. Repair the public route or theme package before activating; readers retain the active theme.',
              )
          }
        } finally {
          await pool.query(
            'DELETE FROM presentation_theme_previews WHERE site_id=$1 AND actor_id=$2',
            [body.site, String(user.id)],
          )
        }
      }
    }
    let token: string | undefined
    if (body.action === 'preview')
      token = await createThemePreview(pool, body.site, String(user.id), body.revision)
    else if (body.action === 'end-preview')
      await pool.query('DELETE FROM presentation_theme_previews WHERE site_id=$1 AND actor_id=$2', [
        body.site,
        String(user.id),
      ])
    else await changeTheme(pool, { ...body, actor: String(user.id) })
    revalidatePath('/', 'layout')
    const response = NextResponse.json(
      { success: true },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
    response.cookies.set('presentation-preview', token ?? '', {
      httpOnly: true,
      sameSite: 'strict',
      secure: new URL(request.url).protocol === 'https:',
      path: '/',
      maxAge: token ? 900 : 0,
    })
    return response
  } catch (error) {
    const message =
      error instanceof Error && !('code' in error) && !('status' in error)
        ? error.message
        : 'Theme operation failed. Check the selected site, database migrations, and installed package.'
    return NextResponse.json({ error: message }, { status: 400 })
  }
}
