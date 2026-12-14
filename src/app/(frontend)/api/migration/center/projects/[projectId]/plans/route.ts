import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { canUseMigrationCenter, isMigrationStaff } from '@/modules/portability/migration/access'
import type {
  MigrationConflictPolicy,
  MigrationFieldMapping,
} from '@/modules/portability/migration/contracts'
import { MigrationInputError } from '@/modules/portability/migration/parse'
import { buildMigrationPlan } from '@/modules/portability/migration/service'
import * as ledger from '@/modules/portability/migration/store'

/**
 * Build a plan = run the dry run (CSI-05 §3 step 4). The dry run
 * performs zero canonical writes (M02); the response is the full
 * report the operator approves against.
 */
export async function POST(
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
  const body = (await request.json().catch(() => null)) as {
    datasets?: { artifactId?: string; mappings?: MigrationFieldMapping[] }[]
    conflictPolicy?: MigrationConflictPolicy
    saveProfileName?: string
  } | null
  if (!body?.datasets?.length)
    return NextResponse.json(
      { error: 'Choose at least one dataset with a mapping.' },
      { status: 400 },
    )
  try {
    const plan = await buildMigrationPlan(payload, {
      projectId,
      datasets: body.datasets.map((dataset) => ({
        artifactId: String(dataset.artifactId ?? ''),
        mappings: dataset.mappings ?? [],
      })),
      conflictPolicy: body.conflictPolicy ?? 'skip',
    })
    if (body.saveProfileName) {
      for (const dataset of plan.artifactIds.map((artifactId) => {
        const spec = plan.mapping as unknown as {
          datasets: { artifactId: string; kind: string; mappings: MigrationFieldMapping[] }[]
        }
        return spec.datasets.find((entry) => entry.artifactId === artifactId)
      })) {
        if (!dataset) continue
        await ledger.saveMappingProfile(payload, {
          siteId: project.siteId,
          name: body.saveProfileName,
          sourceSystem: project.sourceSystem,
          recordKind: dataset.kind as never,
          mapping: dataset.mappings,
          createdById: auth.user ? String(auth.user.id) : null,
        })
      }
    }
    return NextResponse.json({ plan }, { status: 201 })
  } catch (error) {
    if (error instanceof MigrationInputError)
      return NextResponse.json({ error: error.message }, { status: 422 })
    throw error
  }
}
