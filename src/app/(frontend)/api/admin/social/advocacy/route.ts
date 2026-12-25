import configPromise from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'
import {
  AdvocacyError,
  getAdvocacySettings,
  listAdvocacyItems,
  loadAdvocacyReport,
  markHandoffInitiated,
  offerAdvocacyHandoff,
  optInAdvocate,
  optOutAdvocate,
  recordAdvocacyShare,
  recordHandoffParticipation,
  updateAdvocacySettings,
  type AdvocacyScope,
} from '@/modules/social/advocacy'

/**
 * SOI-10 — the advocacy API (charter §8 SOI-10; gates A34–A35).
 *
 * GET returns the site's settings, the library with each item's
 * shareability verdict, and the conversion / member-activation
 * report (advocacy aggregates beside the labeled ACQ-01F
 * first-party section — never blended, never a per-person
 * leaderboard). POST dispatches the operator actions: settings,
 * opt-in, opt-out (immediate), record-share (the advocate's own
 * voluntary action, recorded — never posted by Renegade),
 * handoff-offer, handoff-initiated (proven by a real tracked
 * visit) and handoff-participation (contact linking only as the
 * visitor explicitly consented; marketing consent is always
 * false). There is no send-to-platform action on this route and
 * no external-platform DM is ever sent from here.
 */

async function buildScope(request: Request): Promise<AdvocacyScope | NextResponse> {
  const payload = await getPayload({ config: configPromise })
  const auth = await payload.auth({ headers: request.headers })
  const grant = await resolveOperatorGrantContext(payload, auth?.user)
  if (!grant.authorized || !auth?.user)
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 403 })
  return {
    actorId: String(auth.user.id),
    isGlobalOwner: Boolean(grant.isGlobalOwner),
    authorizedSiteIds: (grant.authorizedSiteIds ?? []).map(String),
  }
}

const isScope = (value: AdvocacyScope | NextResponse): value is AdvocacyScope =>
  !(value instanceof NextResponse)

const windowFromDays = (days: number, now = new Date()) => ({
  start: new Date(now.getTime() - days * 86_400_000).toISOString(),
  end: now.toISOString(),
})

export async function GET(request: Request) {
  const scope = await buildScope(request)
  if (!isScope(scope)) return scope
  const payload = await getPayload({ config: configPromise })
  const { searchParams } = new URL(request.url)
  const siteId = searchParams.get('siteId') ?? scope.authorizedSiteIds[0]
  if (!siteId) return NextResponse.json({ error: 'siteId is required.' }, { status: 400 })
  if (!scope.isGlobalOwner && !scope.authorizedSiteIds.includes(siteId))
    return NextResponse.json(
      { error: 'Forbidden. You do not have operator access to this site.' },
      { status: 403 },
    )
  const windowDays = Math.min(90, Math.max(1, Number(searchParams.get('windowDays') ?? 28) || 28))
  try {
    const [settings, items, report] = await Promise.all([
      getAdvocacySettings(payload, scope, siteId),
      listAdvocacyItems(payload, scope, siteId),
      loadAdvocacyReport(payload, scope, { siteId, window: windowFromDays(windowDays) }),
    ])
    return NextResponse.json({ settings, items, report })
  } catch (error) {
    if (error instanceof AdvocacyError)
      return NextResponse.json({ error: error.message, code: error.code }, { status: 400 })
    throw error
  }
}

export async function POST(request: Request) {
  const scope = await buildScope(request)
  if (!isScope(scope)) return scope
  const payload = await getPayload({ config: configPromise })
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body.action !== 'string' || typeof body.siteId !== 'string')
    return NextResponse.json({ error: 'action and siteId are required.' }, { status: 400 })
  const siteId = body.siteId
  if (!scope.isGlobalOwner && !scope.authorizedSiteIds.includes(siteId))
    return NextResponse.json(
      { error: 'Forbidden. You do not have operator access to this site.' },
      { status: 403 },
    )
  try {
    switch (body.action) {
      case 'settings': {
        const settings = await updateAdvocacySettings(payload, scope, siteId, {
          enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
          staffAdvocatesEnabled:
            typeof body.staffAdvocatesEnabled === 'boolean'
              ? body.staffAdvocatesEnabled
              : undefined,
          memberAdvocatesEnabled:
            typeof body.memberAdvocatesEnabled === 'boolean'
              ? body.memberAdvocatesEnabled
              : undefined,
        })
        return NextResponse.json({ settings })
      }
      case 'opt-in':
      case 'opt-out': {
        const participantType = body.participantType === 'member' ? 'member' : 'staff'
        const participantId = typeof body.participantId === 'string' ? body.participantId : ''
        if (!participantId)
          return NextResponse.json({ error: 'participantId is required.' }, { status: 400 })
        const enrollment =
          body.action === 'opt-in'
            ? await optInAdvocate(payload, scope, { siteId, participantType, participantId })
            : await optOutAdvocate(payload, scope, { siteId, participantType, participantId })
        return NextResponse.json({ enrollment })
      }
      case 'record-share': {
        const result = await recordAdvocacyShare(payload, scope, {
          siteId,
          itemId: String(body.itemId ?? ''),
          participantType: body.participantType === 'member' ? 'member' : 'staff',
          participantId: String(body.participantId ?? ''),
          method: body.method === 'native-share' ? 'native-share' : 'manual-copy',
          variantLabel: typeof body.variantLabel === 'string' ? body.variantLabel : null,
          editedText: typeof body.editedText === 'string' ? body.editedText : null,
        })
        return NextResponse.json(result)
      }
      case 'handoff-offer': {
        const result = await offerAdvocacyHandoff(payload, scope, {
          siteId,
          conversationId: typeof body.conversationId === 'string' ? body.conversationId : null,
          itemId: typeof body.itemId === 'string' ? body.itemId : null,
          destinationKind: typeof body.destinationKind === 'string' ? body.destinationKind : null,
          destinationPath: typeof body.destinationPath === 'string' ? body.destinationPath : null,
        })
        return NextResponse.json(result)
      }
      case 'handoff-initiated': {
        const result = await markHandoffInitiated(payload, scope, {
          siteId,
          handoffId: String(body.handoffId ?? ''),
        })
        return NextResponse.json(result)
      }
      case 'handoff-participation': {
        const result = await recordHandoffParticipation(payload, scope, {
          siteId,
          handoffId: String(body.handoffId ?? ''),
          contactLinkConsented: body.contactLinkConsented,
          linkedParticipantId: body.linkedParticipantId,
          marketingConsent: body.marketingConsent,
        })
        return NextResponse.json(result)
      }
      default:
        return NextResponse.json({ error: `Unknown action: ${body.action}` }, { status: 400 })
    }
  } catch (error) {
    if (error instanceof AdvocacyError)
      return NextResponse.json({ error: error.message, code: error.code }, { status: 400 })
    throw error
  }
}
