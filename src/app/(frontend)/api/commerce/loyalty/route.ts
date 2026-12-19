import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'
import { memberLoyaltyView } from '@/modules/commerce/member-loyalty'
import { catalogSiteForHost } from '@/modules/commerce/site-scope'
import { currentMember, readMemberSession } from '@/modules/identity/member-identity'

const privateResponse = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' }

export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const memberId = await currentMember(payload as never, readMemberSession(request.headers))
  if (!memberId)
    return NextResponse.json(
      { error: 'Authentication required.' },
      { status: 401, headers: privateResponse },
    )
  try {
    const siteId = await catalogSiteForHost(payload, request.headers.get('host'))
    const loyalty = await memberLoyaltyView(payload, { siteId, memberId })
    return NextResponse.json({ loyalty }, { headers: privateResponse })
  } catch {
    return NextResponse.json(
      { error: 'Points could not be loaded.' },
      { status: 503, headers: privateResponse },
    )
  }
}
