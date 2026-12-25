import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'
import { readBoundedText } from '@/modules/core/external-boundary'
import {
  checkOperatorRecordAccess,
  resolveOperatorGrantContext,
} from '@/modules/operations/operator-grants'
import { assertTeamPermission } from '@/modules/collaboration/service'
import { samePublicOrigin } from '@/modules/public/site-scope'
import { isLayoutTrashed } from '@/modules/presentation/composition'
import { previewFigmaFile } from '@/modules/portability/designer-handoff'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
type Args = { params: Promise<{ id: string }> }
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
const denied = () => json({ error: 'Layout design preview access denied.' }, 403)
const idOf = (value: unknown) =>
  typeof value === 'string' ? value : String((value as { id?: unknown } | null)?.id ?? '')

/** A bounded local file preview, never an acquisition or publish endpoint.
 * Stored layout site/theme/path and current revision are authoritative. */
export async function POST(request: Request, { params }: Args) {
  try {
    const payload = await getPayload({ config })
    if (!(await samePublicOrigin(payload, request, true))) return denied()
    const { user } = await payload.auth({ headers: request.headers })
    if (!user || !['owner', 'administrator', 'staff'].includes(String(user.role))) return denied()
    const { id } = await params
    if (!(await checkOperatorRecordAccess(payload, user, 'page-layouts', id))) return denied()
    const layout = await payload
      .findByID({
        collection: 'page-layouts',
        id,
        depth: 0,
        overrideAccess: false,
        user,
      })
      .catch(() => null)
    if (!layout) return denied()
    const siteId = idOf(layout.site)
    const grant = await resolveOperatorGrantContext(payload, user)
    if (!grant.authorized || (!grant.isGlobalOwner && !grant.authorizedSiteIds.includes(siteId)))
      return denied()
    if (!grant.isGlobalOwner) {
      if (!grant.user.member) return denied()
      try {
        await assertTeamPermission(
          payload as never,
          grant.user.member,
          { kind: 'site', siteId },
          'content.edit',
        )
      } catch {
        return denied()
      }
    }
    if (
      isLayoutTrashed(layout as unknown as Record<string, unknown>) ||
      (layout.surface && layout.surface !== 'page') ||
      (layout.slot && layout.slot !== 'main')
    )
      return json({ error: 'Select an active page layout for design preview.' }, 409)
    const query = new URL(request.url).searchParams
    const frameId = query.get('frameId')
    const revision = query.get('revision')
    if (!frameId || !revision || !/^\d+$/.test(revision))
      return json({ error: 'Select a frame and current layout revision.' }, 400)
    if (Number(revision) !== Number(layout.revision))
      return json({ error: 'Draft revision changed. Reload before previewing.' }, 409)
    if (Number(request.headers.get('content-length') ?? 0) > 1_048_576)
      return json({ error: 'Design JSON exceeds the 1 MiB input limit.' }, 413)
    let source: string | null
    try {
      source = await readBoundedText(request, 1_048_576)
    } catch {
      return json({ error: 'Design JSON exceeds the 1 MiB input limit or could not be read.' }, 413)
    }
    if (!source) return json({ error: 'Provide a local Figma file JSON export.' }, 400)
    try {
      const preview = previewFigmaFile(source, {
        frameId,
        siteId,
        path: String(layout.path),
        themeId: layout.themeId ?? 'neutral-starter',
      })
      return json({ preview, layoutId: id, baseRevision: Number(layout.revision) })
    } catch (error) {
      return json(
        {
          error:
            error instanceof SyntaxError
              ? 'Invalid design JSON.'
              : error instanceof Error
                ? error.message
                : 'Design preview unavailable.',
        },
        422,
      )
    }
  } catch {
    return json({ error: 'Design preview unavailable.' }, 503)
  }
}
