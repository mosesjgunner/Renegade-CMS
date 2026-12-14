import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { canUseMigrationCenter, isMigrationStaff } from '@/modules/portability/migration/access'
import { MigrationInputError } from '@/modules/portability/migration/parse'
import { startMigrationRun } from '@/modules/portability/migration/service'
import * as ledger from '@/modules/portability/migration/store'

/** Start a run of an approved plan (CSI-05 §3 step 6). Execution is the durable job's. */
export async function POST(request: Request, { params }: { params: Promise<{ planId: string }> }) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!isMigrationStaff(auth.user))
    return NextResponse.json({ error: 'Migration Center requires staff access.' }, { status: 403 })
  const { planId } = await params
  const plan = await ledger.getPlan(payload, planId)
  if (!plan) return NextResponse.json({ error: 'Plan not found.' }, { status: 404 })
  const project = await ledger.getProject(payload, plan.projectId)
  if (!project || !(await canUseMigrationCenter(payload, auth.user, project.siteId)))
    return NextResponse.json(
      { error: 'You do not hold migration authority for this site.' },
      { status: 403 },
    )
  try {
    const run = await startMigrationRun(payload, planId, auth.user ? String(auth.user.id) : null)
    return NextResponse.json({ run }, { status: 201 })
  } catch (error) {
    if (error instanceof MigrationInputError)
      return NextResponse.json({ error: error.message }, { status: 409 })
    throw error
  }
}
