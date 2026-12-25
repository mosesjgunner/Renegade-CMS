import {
  checkOperatorRecordAccess,
  resolveOperatorGrantContext,
} from '@/modules/operations/operator-grants'
import { assertTeamPermission } from '@/modules/collaboration/service'
import { samePublicOrigin } from '@/modules/public/site-scope'
import { withLayoutWriteLock } from '@/modules/presentation/layout-write-lock'
import {
  ConversionReviewError,
  readConversionReview,
  recordConversionReviewDecision,
  type ConversionReviewDecisionKind,
} from '@/modules/portability/legacy-migration/conversion-review'
import config from '@payload-config'
import { createLocalReq, getPayload } from 'payload'
import { NextResponse } from 'next/server'

type Args = { params: Promise<{ id: string }> }
const staff = (user: { role?: string } | null | undefined) =>
  user?.role === 'owner' || user?.role === 'administrator' || user?.role === 'staff'

export async function GET(request: Request, { params }: Args) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!staff(auth.user))
    return NextResponse.json({ error: 'Layout editing requires staff access.' }, { status: 403 })
  const id = (await params).id
  if (!(await checkOperatorRecordAccess(payload, auth.user, 'page-layouts', id)))
    return NextResponse.json({ error: 'Layout access denied.' }, { status: 403 })
  const req = await createLocalReq({ user: auth.user ?? undefined }, payload)
  const record = await payload.findByID({
    collection: 'page-layouts',
    id,
    depth: 0,
    req,
    overrideAccess: false,
  })
  return NextResponse.json({ review: readConversionReview(record as never) })
}

export async function POST(request: Request, { params }: Args) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!staff(auth.user))
    return NextResponse.json({ error: 'Layout editing requires staff access.' }, { status: 403 })
  const id = (await params).id
  if (!(await checkOperatorRecordAccess(payload, auth.user, 'page-layouts', id)))
    return NextResponse.json({ error: 'Layout access denied.' }, { status: 403 })
  const body = (await request.json()) as {
    location?: string
    decision?: ConversionReviewDecisionKind
    replacementBlockId?: string
    expectedSourceHash?: string
  }
  if (!body.location || !body.decision)
    return NextResponse.json({ error: 'A location and a decision are required.' }, { status: 400 })
  const { location, decision } = body
  return withLayoutWriteLock(payload, id, async () => {
    try {
      const freshAuth = await payload.auth({ headers: request.headers })
      if (!staff(freshAuth.user) || freshAuth.user?.id !== auth.user?.id)
        return NextResponse.json({ error: 'Layout access denied.' }, { status: 403 })
      const req = await createLocalReq({ user: freshAuth.user ?? undefined }, payload)
      const record = await payload.findByID({
        collection: 'page-layouts',
        id,
        depth: 0,
        req,
        overrideAccess: false,
      })
      const current = readConversionReview(record as never)
      if (current?.sourceId.startsWith('figma-local:')) {
        const siteId = typeof record.site === 'string' ? record.site : String(record.site?.id ?? '')
        const grant = await resolveOperatorGrantContext(payload, freshAuth.user)
        if (
          !(await samePublicOrigin(payload, request, true)) ||
          !grant.authorized ||
          (!grant.isGlobalOwner &&
            (!grant.authorizedSiteIds.includes(siteId) || !grant.user.member))
        )
          return NextResponse.json({ error: 'Layout access denied.' }, { status: 403 })
        if (!grant.isGlobalOwner) {
          try {
            await assertTeamPermission(
              payload as never,
              grant.user.member!,
              { kind: 'site', siteId },
              'content.edit',
            )
          } catch {
            return NextResponse.json({ error: 'Layout access denied.' }, { status: 403 })
          }
        }
      }
      const review = await recordConversionReviewDecision(payload, {
        layoutId: id,
        user: freshAuth.user,
        req,
        location,
        decision,
        replacementBlockId: body.replacementBlockId,
        expectedSourceHash: body.expectedSourceHash,
      })
      return NextResponse.json({ review })
    } catch (error) {
      if (error instanceof ConversionReviewError) {
        return NextResponse.json({ error: error.message }, { status: 422 })
      }
      throw error
    }
  })
}
