import configPromise from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'
import {
  ReleaseError,
  buildCapabilityMatrix,
  completeReleaseOnboarding,
  engageOperationsKillSwitch,
  getReleaseSettings,
  loadWorkspaceOverview,
  releaseOperationsKillSwitch,
  updateReleaseSettings,
  validateReleaseSettingsPatch,
  ONBOARDING_STEPS,
  type ReleaseScope,
} from '@/modules/social/release'

/**
 * SOI-12 — the release / workspace API (charter §8 SOI-12;
 * gates A39–A44).
 *
 * GET returns, for one site: the workspace overview (accounts
 * with live capability verdicts, unresolved inbox count, unknown
 * actions, next scheduled posts, held items, operations state),
 * the release settings, the onboarding wizard steps and the
 * supported network/action capability matrix. The matrix is
 * honest by construction: no row is `live verified` and every
 * `liveTestedDate` is null — gate A43 live smoke is blocked on
 * owner-supplied accounts, and harness evidence is never
 * dressed up as live proof.
 *
 * POST dispatches the administrator actions: `settings`
 * (demo mode + schedule/retention/alert-cap defaults),
 * `complete-onboarding`, `kill-switch-engage` (holds every
 * pending queue item for the site via the SOI-06 pause
 * machinery) and `kill-switch-release` (clears the flag; held
 * items stay held until an operator resumes them deliberately).
 * There is no send action on this route, no tier/plan action,
 * and no Ads action — SOI-11 is off and not built.
 */

async function buildScope(request: Request): Promise<ReleaseScope | NextResponse> {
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

const isScope = (value: ReleaseScope | NextResponse): value is ReleaseScope =>
  !(value instanceof NextResponse)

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
  try {
    const [overview, settings] = await Promise.all([
      loadWorkspaceOverview(payload, scope, siteId),
      getReleaseSettings(payload, scope, siteId),
    ])
    return NextResponse.json({
      overview,
      settings,
      onboardingSteps: ONBOARDING_STEPS,
      capabilityMatrix: buildCapabilityMatrix(),
    })
  } catch (error) {
    if (error instanceof ReleaseError)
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
        const settings = await updateReleaseSettings(
          payload,
          scope,
          siteId,
          validateReleaseSettingsPatch(body),
        )
        return NextResponse.json({ settings })
      }
      case 'complete-onboarding': {
        const settings = await completeReleaseOnboarding(payload, scope, siteId)
        return NextResponse.json({ settings })
      }
      case 'kill-switch-engage': {
        const result = await engageOperationsKillSwitch(payload, scope, siteId)
        return NextResponse.json(result)
      }
      case 'kill-switch-release': {
        const result = await releaseOperationsKillSwitch(payload, scope, siteId)
        return NextResponse.json(result)
      }
      default:
        return NextResponse.json({ error: `Unknown action: ${body.action}` }, { status: 400 })
    }
  } catch (error) {
    if (error instanceof ReleaseError)
      return NextResponse.json({ error: error.message, code: error.code }, { status: 400 })
    throw error
  }
}
