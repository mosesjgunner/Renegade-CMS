import { readLegacyRequest } from '@/modules/portability/legacy-migration'
import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { inspectLegacySite } from '@/modules/portability/legacy-migration'

const staff = (user: { role?: string } | null | undefined) =>
  user?.role === 'owner' || user?.role === 'administrator' || user?.role === 'staff'

export async function POST(request: Request) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!staff(auth.user)) {
    return NextResponse.json({ error: 'Legacy migration requires staff access.' }, { status: 403 })
  }

  let body: { wxr?: string }
  try {
    body = await readLegacyRequest(request, true)
  } catch {
    return NextResponse.json({ error: 'Invalid or oversized migration request.' }, { status: 400 })
  }
  if (typeof body.wxr !== 'string' || !body.wxr) {
    return NextResponse.json({ error: 'WXR content is required.' }, { status: 400 })
  }

  const result = inspectLegacySite({ wxr: body.wxr })
  return NextResponse.json(result, { status: result.valid ? 200 : 422 })
}
