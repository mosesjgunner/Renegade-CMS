import config from '@payload-config'
import { getPayload } from 'payload'

import { loadConfig } from '@/modules/core/config'
import {
  getStaffEnrollmentDetails,
  StaffEnrollmentError,
} from '@/modules/operations/staff-enrollment'

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  return enrollmentDetails(searchParams.get('token') ?? '', searchParams.get('siteId') ?? undefined)
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null)
  return enrollmentDetails(
    typeof body?.token === 'string' ? body.token : '',
    typeof body?.siteId === 'string' ? body.siteId : undefined,
  )
}

const privateResponse = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }

async function enrollmentDetails(token: string, siteId?: string) {
  try {
    const payload = await getPayload({ config })
    const runtimeConfig = loadConfig()

    const details = await getStaffEnrollmentDetails(payload, runtimeConfig, token, siteId)
    return Response.json(details, { headers: privateResponse })
  } catch (error) {
    const status =
      error instanceof StaffEnrollmentError
        ? error.code === 'TOKEN_EXPIRED' ||
          error.code === 'TOKEN_ALREADY_USED' ||
          error.code === 'TOKEN_REVOKED'
          ? 410
          : 400
        : 500
    const message = error instanceof Error ? error.message : 'Enrollment invitation is unavailable.'
    const code =
      error instanceof StaffEnrollmentError
        ? error.code === 'TOKEN_REVOKED'
          ? 'INVALID_TOKEN'
          : error.code
        : 'UNKNOWN_ERROR'
    return Response.json({ error: message, code }, { status, headers: privateResponse })
  }
}
