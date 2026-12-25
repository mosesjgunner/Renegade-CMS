import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { migrationLedger as ledger } from '@/modules/portability/migration'
import { canUseMigrationCenter, isMigrationStaff } from '@/modules/portability/migration/access'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ projectId: string }> },
) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!isMigrationStaff(auth.user))
    return NextResponse.json({ error: 'Migration Center requires staff access.' }, { status: 403 })
  const { projectId } = await params
  const project = await ledger.getProject(payload, projectId)
  if (!project) return NextResponse.json({ error: 'Project not found.' }, { status: 404 })
  if (!(await canUseMigrationCenter(payload, auth.user, project.siteId)))
    return NextResponse.json(
      { error: 'You do not hold migration authority for this site.' },
      { status: 403 },
    )
  const [artifacts, plans, runs, profiles, manualTasks] = await Promise.all([
    ledger.listArtifacts(payload, projectId),
    ledger.listPlans(payload, projectId),
    ledger.listRuns(payload, projectId),
    ledger.listMappingProfiles(payload, project.siteId),
    ledger.listManualTasks(payload, projectId),
  ])
  return NextResponse.json({
    project,
    // Source text is never served back over HTTP (CSI-05 §6).
    artifacts: artifacts.map(({ sourceText: _sourceText, ...rest }) => rest),
    plans,
    runs,
    profiles,
    // CSI-05B: manual handoff tasks raised by the project's adapter.
    // A task is an operator to-do, never a delivery record.
    manualTasks,
  })
}
