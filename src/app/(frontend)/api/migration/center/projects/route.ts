import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { canUseMigrationCenter, isMigrationStaff } from '@/modules/portability/migration/access'
import { MigrationInputError } from '@/modules/portability/migration/parse'
import * as ledger from '@/modules/portability/migration/store'

export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!isMigrationStaff(auth.user))
    return NextResponse.json({ error: 'Migration Center requires staff access.' }, { status: 403 })
  const siteId = new URL(request.url).searchParams.get('siteId')
  if (!siteId) return NextResponse.json({ error: 'siteId is required.' }, { status: 400 })
  if (!(await canUseMigrationCenter(payload, auth.user, siteId)))
    return NextResponse.json(
      { error: 'You do not hold migration authority for this site.' },
      { status: 403 },
    )
  const { executeDbQuery } = await import('@/modules/community/db-query')
  const rows = await executeDbQuery<Record<string, unknown>>(
    payload,
    `SELECT id, source_system, source_instance, status, created_at FROM migration_projects WHERE site_id = $1 ORDER BY created_at DESC`,
    [siteId],
  )
  return NextResponse.json({
    projects: rows.map((row) => ({
      id: String(row.id),
      sourceSystem: String(row.source_system),
      sourceInstance: String(row.source_instance),
      status: String(row.status),
      createdAt: String(row.created_at),
    })),
  })
}

export async function POST(request: Request) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!isMigrationStaff(auth.user))
    return NextResponse.json({ error: 'Migration Center requires staff access.' }, { status: 403 })
  const body = (await request.json().catch(() => null)) as {
    siteId?: string
    sourceSystem?: string
    sourceInstance?: string
    purpose?: string
    authorizationNote?: string
  } | null
  if (!body?.siteId || !body.sourceSystem || !body.sourceInstance)
    return NextResponse.json(
      { error: 'siteId, sourceSystem and sourceInstance are required.' },
      { status: 400 },
    )
  if (!(await canUseMigrationCenter(payload, auth.user, body.siteId)))
    return NextResponse.json(
      { error: 'You do not hold migration authority for this site.' },
      { status: 403 },
    )
  try {
    const project = await ledger.createProject(payload, {
      siteId: body.siteId,
      sourceSystem: body.sourceSystem,
      sourceInstance: body.sourceInstance,
      purpose: body.purpose ?? '',
      authorizationNote: body.authorizationNote ?? '',
      createdById: auth.user ? String(auth.user.id) : null,
    })
    return NextResponse.json({ project }, { status: 201 })
  } catch (error) {
    if (error instanceof MigrationInputError)
      return NextResponse.json({ error: error.message }, { status: 400 })
    throw error
  }
}
