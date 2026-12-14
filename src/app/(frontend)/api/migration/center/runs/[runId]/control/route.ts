import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { canUseMigrationCenter, isMigrationStaff } from '@/modules/portability/migration/access'
import { MigrationInputError } from '@/modules/portability/migration/parse'
import { setMigrationRunControl } from '@/modules/portability/migration/service'
import * as ledger from '@/modules/portability/migration/store'

/** Pause / resume / cancel (CSI-05 §3 step 6): states on the durable run row, honored between batches. */
export async function POST(request: Request, { params }: { params: Promise<{ runId: string }> }) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!isMigrationStaff(auth.user))
    return NextResponse.json({ error: 'Migration Center requires staff access.' }, { status: 403 })
  const { runId } = await params
  const run = await ledger.getRun(payload, runId)
  if (!run) return NextResponse.json({ error: 'Run not found.' }, { status: 404 })
  if (!(await canUseMigrationCenter(payload, auth.user, run.siteId)))
    return NextResponse.json(
      { error: 'You do not hold migration authority for this site.' },
      { status: 403 },
    )
  const body = (await request.json().catch(() => null)) as { action?: string } | null
  if (body?.action !== 'pause' && body?.action !== 'resume' && body?.action !== 'cancel')
    return NextResponse.json({ error: 'action must be pause, resume or cancel.' }, { status: 400 })
  try {
    const updated = await setMigrationRunControl(payload, runId, body.action)
    return NextResponse.json({ run: updated })
  } catch (error) {
    if (error instanceof MigrationInputError)
      return NextResponse.json({ error: error.message }, { status: 409 })
    throw error
  }
}
