import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { canUseMigrationCenter, isMigrationStaff } from '@/modules/portability/migration/access'
import { MigrationInputError } from '@/modules/portability/migration/parse'
import { publishMigrationRun } from '@/modules/portability/migration/service'
import * as ledger from '@/modules/portability/migration/store'

/**
 * Publish approval (CSI-05 §3 step 5): a separate recorded decision
 * from the import approval. Takes only this run's staged records to
 * their planned visibility. Invitation sends are NOT part of this
 * slice — imported members stay unsent invitation candidates.
 */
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
  if (!auth.user) return NextResponse.json({ error: 'Staff access required.' }, { status: 403 })
  try {
    const updated = await publishMigrationRun(payload, runId, String(auth.user.id))
    return NextResponse.json({ run: updated })
  } catch (error) {
    if (error instanceof MigrationInputError)
      return NextResponse.json({ error: error.message }, { status: 409 })
    throw error
  }
}
