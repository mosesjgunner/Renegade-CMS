import { createHmac, timingSafeEqual } from 'node:crypto'
import config from '@payload-config'
import { createLocalReq, getPayload } from 'payload'
import { NextResponse } from 'next/server'
import { loadConfig } from '@/modules/core/config'
import { readBoundedText } from '@/modules/core/external-boundary'
import {
  checkOperatorRecordAccess,
  resolveOperatorGrantContext,
} from '@/modules/operations/operator-grants'
import { assertTeamPermission } from '@/modules/collaboration/service'
import { samePublicOrigin } from '@/modules/public/site-scope'
import { withLayoutWriteLock } from '@/modules/presentation/layout-write-lock'
import { isLayoutTrashed } from '@/modules/presentation/composition'
import {
  applyReviewedDesign,
  DesignApplyConflict,
  previewFigmaFile,
  type FigmaHandoffPreview,
  type DesignConflict,
  type DesignConflictChoice,
} from '@/modules/portability/designer-handoff'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
type Args = { params: Promise<{ id: string }> }
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
const denied = () => json({ error: 'Layout design access denied.' }, 403)
const idOf = (value: unknown) =>
  typeof value === 'string' ? value : String((value as { id?: unknown } | null)?.id ?? '')

/** Bounded local file preview or reviewed draft apply, never acquisition or publication.
 * Stored layout site/theme/path and current revision are authoritative. */
export async function POST(request: Request, { params }: Args) {
  try {
    const payload = await getPayload({ config })
    if (!(await samePublicOrigin(payload, request, true))) return denied()
    const { user } = await payload.auth({ headers: request.headers })
    if (!user || !['owner', 'administrator', 'staff'].includes(String(user.role))) return denied()
    const { id } = await params
    async function authorizedLayout(actor: NonNullable<typeof user>) {
      if (!['owner', 'administrator', 'staff'].includes(String(actor.role))) return null
      if (!(await checkOperatorRecordAccess(payload, actor, 'page-layouts', id))) return null
      const layout = await payload
        .findByID({
          collection: 'page-layouts',
          id,
          depth: 0,
          overrideAccess: false,
          user: actor,
        })
        .catch(() => null)
      if (!layout) return null
      const siteId = idOf(layout.site)
      const grant = await resolveOperatorGrantContext(payload, actor)
      if (!grant.authorized || (!grant.isGlobalOwner && !grant.authorizedSiteIds.includes(siteId)))
        return null
      if (!grant.isGlobalOwner) {
        if (!grant.user.member) return null
        try {
          await assertTeamPermission(
            payload as never,
            grant.user.member,
            { kind: 'site', siteId },
            'content.edit',
          )
        } catch {
          return null
        }
      }
      return { layout, siteId }
    }
    const authorized = await authorizedLayout(user)
    if (!authorized) return denied()
    const { layout } = authorized
    function active(row: typeof layout) {
      return (
        !isLayoutTrashed(row as unknown as Record<string, unknown>) &&
        (!row.surface || row.surface === 'page') &&
        (!row.slot || row.slot === 'main')
      )
    }
    if (!active(layout))
      return json({ error: 'Select an active page layout for design preview.' }, 409)
    const query = new URL(request.url).searchParams
    const frameId = query.get('frameId')
    const revision = query.get('revision')
    if (!frameId || !revision || !/^\d+$/.test(revision))
      return json({ error: 'Select a frame and current layout revision.' }, 400)
    if (Number(revision) !== Number(layout.revision))
      return json({ error: 'Draft revision changed. Reload before previewing.' }, 409)
    const mode = query.get('mode')
    if (mode !== null && mode !== 'apply' && mode !== 'resolve')
      return json({ error: 'Unknown design operation.' }, 400)
    // The resolve envelope holds the same bounded source plus explicit choices.
    const limit = mode === 'resolve' ? 2_228_224 : 1_048_576
    if (Number(request.headers.get('content-length') ?? 0) > limit)
      return json({ error: 'Design JSON exceeds the 1 MiB input limit.' }, 413)
    let source: string | null
    try {
      source = await readBoundedText(request, limit)
    } catch {
      return json({ error: 'Design JSON exceeds the 1 MiB input limit or could not be read.' }, 413)
    }
    if (!source) return json({ error: 'Provide a local Figma file JSON export.' }, 400)
    let conflictReview: { receipt: string; choices: DesignConflictChoice[] } | undefined
    if (mode === 'resolve') {
      try {
        const envelope = JSON.parse(source) as {
          source?: unknown
          receipt?: unknown
          choices?: unknown
        }
        if (
          !envelope ||
          typeof envelope.source !== 'string' ||
          Buffer.byteLength(envelope.source) > 1_048_576 ||
          typeof envelope.receipt !== 'string' ||
          !/^[a-f0-9]{64}$/.test(envelope.receipt) ||
          !Array.isArray(envelope.choices) ||
          !envelope.choices.length ||
          envelope.choices.length > 300 ||
          envelope.choices.some(
            (choice) =>
              !Array.isArray(choice) ||
              choice.length !== 2 ||
              typeof choice[0] !== 'string' ||
              choice[0].length > 126 ||
              (choice[1] !== 'keep-local' && choice[1] !== 'accept-source'),
          )
        )
          return json({ error: 'Provide a valid conflict receipt and explicit choices.' }, 400)
        source = envelope.source
        conflictReview = { receipt: envelope.receipt, choices: envelope.choices }
      } catch {
        return json({ error: 'Invalid conflict review.' }, 400)
      }
    }
    const reviewedHash = query.get('reviewedHash')
    if (mode !== null && (!reviewedHash || !/^[a-f0-9]{64}$/.test(reviewedHash)))
      return json({ error: 'Review the exact source preview before applying.' }, 400)
    const receipt = (preview: FigmaHandoffPreview) =>
      createHmac('sha256', loadConfig().payloadSecret)
        .update(
          JSON.stringify(['figma-preview-v1', String(user.id), id, revision, frameId, preview]),
        )
        .digest('hex')
    try {
      const prepare = (current: typeof authorized) =>
        previewFigmaFile(source!, {
          frameId,
          siteId: current.siteId,
          path: String(current.layout.path),
          themeId: current.layout.themeId ?? 'neutral-starter',
        })
      if (mode === null) {
        const preview = prepare(authorized)
        return json({
          preview,
          layoutId: id,
          baseRevision: Number(layout.revision),
          receipt: receipt(preview),
        })
      }
      return await withLayoutWriteLock(payload, id, async () => {
        const freshAuth = await payload.auth({ headers: request.headers })
        if (freshAuth.user?.id !== user.id) return denied()
        const current = await authorizedLayout(freshAuth.user)
        if (!current) return denied()
        if (!active(current.layout) || Number(revision) !== Number(current.layout.revision))
          return json({ error: 'Draft revision changed. Reload and review the source again.' }, 409)
        const preview = prepare(current)
        if (preview.source.sha256 !== reviewedHash)
          return json({ error: 'Source changed. Preview and review the exact file again.' }, 409)
        const reviewedReceipt = query.get('receipt')
        if (
          !reviewedReceipt ||
          !/^[a-f0-9]{64}$/.test(reviewedReceipt) ||
          !timingSafeEqual(
            Buffer.from(reviewedReceipt, 'hex'),
            Buffer.from(receipt(preview), 'hex'),
          )
        )
          return json(
            { error: 'Preview and review the exact file and draft before applying.' },
            409,
          )
        const conflictReceipt = (conflicts: DesignConflict[]) =>
          createHmac('sha256', loadConfig().payloadSecret)
            .update(
              JSON.stringify([
                'figma-conflicts-v1',
                String(user.id),
                current.siteId,
                id,
                revision,
                receipt(preview),
                current.layout.blocks,
                current.layout.unknownBlocks,
                current.layout.revisionHistory,
                conflicts,
              ]),
            )
            .digest('hex')
        const result = await applyReviewedDesign(
          payload,
          await createLocalReq({ user: freshAuth.user }, payload),
          current.layout as unknown as Record<string, unknown>,
          preview,
          query.get('sameSource') === 'true',
          conflictReview && {
            choices: conflictReview.choices,
            matches: (conflicts) =>
              timingSafeEqual(
                Buffer.from(conflictReview!.receipt, 'hex'),
                Buffer.from(conflictReceipt(conflicts), 'hex'),
              ),
          },
        )
        if (result.conflicts.length)
          return json(
            {
              error: 'Existing local edits conflict with this source. No changes saved.',
              conflicts: result.conflicts,
              conflictReceipt: conflictReceipt(result.conflicts),
            },
            409,
          )
        return json(result)
      })
    } catch (error) {
      if (error instanceof DesignApplyConflict) return json({ error: error.message }, 409)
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
