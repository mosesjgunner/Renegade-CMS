import config from '@payload-config'
import { getPayload } from 'payload'
import {
  canManageLoyalty,
  parseLoyaltyRule,
  readLoyaltyRules,
  saveLoyaltyRule,
  validLoyaltyScope,
} from '@/modules/commerce/loyalty-admin'

const answer = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })

async function context(request: Request) {
  const { searchParams } = new URL(request.url)
  const scope = {
    siteId: searchParams.get('siteId') ?? '',
    currency: searchParams.get('currency') ?? '',
  }
  if (!validLoyaltyScope(scope))
    return { error: answer({ error: 'Choose a site and a three-letter currency.' }, 400) }
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: request.headers })
  if (!(await canManageLoyalty(payload, user, scope.siteId)))
    return { error: answer({ error: 'Loyalty settings are unavailable for this site.' }, 403) }
  return { payload, scope }
}

export async function GET(request: Request) {
  const result = await context(request)
  if (result.error) return result.error
  return answer(await readLoyaltyRules(result.payload, result.scope))
}

export async function PUT(request: Request) {
  if (request.headers.get('origin') !== new URL(request.url).origin)
    return answer({ error: 'Invalid origin.' }, 403)
  const result = await context(request)
  if (result.error) return result.error
  const change = parseLoyaltyRule(await request.json().catch(() => null))
  if (!change)
    return answer(
      { error: 'Enter valid whole points and a positive amount in minor currency units.' },
      400,
    )
  const rule = await saveLoyaltyRule(result.payload, result.scope, change)
  return rule
    ? answer({ rule })
    : answer({ error: 'This rule changed since you opened it. Reload it before saving.' }, 409)
}
