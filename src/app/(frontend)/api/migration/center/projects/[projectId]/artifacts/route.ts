import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { canUseMigrationCenter, isMigrationStaff } from '@/modules/portability/migration/access'
import {
  MIGRATION_KIND_ORDER,
  type MigrationRecordKind,
} from '@/modules/portability/migration/contracts'
import { inspectMigrationUpload, MigrationInputError } from '@/modules/portability/migration/parse'
import * as ledger from '@/modules/portability/migration/store'

/**
 * Upload + inspect (CSI-05 §3 steps 1–2): the file is inspected as
 * hostile input, inventoried, and stored as a bounded artifact. No
 * canonical destination is touched by an upload.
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
  const form = await request.formData().catch(() => null)
  const file = form?.get('file')
  const kind = String(form?.get('kind') ?? '')
  if (!(file instanceof File))
    return NextResponse.json({ error: 'Choose a CSV or JSON export file.' }, { status: 400 })
  if (!(MIGRATION_KIND_ORDER as readonly string[]).includes(kind))
    return NextResponse.json(
      { error: `Record kind must be one of: ${MIGRATION_KIND_ORDER.join(', ')}.` },
      { status: 400 },
    )
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const inspected = inspectMigrationUpload({ filename: file.name, bytes })
    const artifact = await ledger.createArtifact(payload, {
      projectId,
      format: inspected.format,
      recordKind: kind as MigrationRecordKind,
      byteSize: inspected.byteSize,
      rowCount: inspected.rows.length,
      sourceChecksum: inspected.sourceChecksum,
      headers: inspected.headers,
      sourceText: new TextDecoder().decode(bytes),
    })
    return NextResponse.json(
      {
        artifact: {
          id: artifact.id,
          format: artifact.format,
          recordKind: artifact.recordKind,
          byteSize: artifact.byteSize,
          rowCount: artifact.rowCount,
          sourceChecksum: artifact.sourceChecksum,
          headers: artifact.headers,
          expiresAt: artifact.expiresAt,
        },
        inventory: {
          headers: inspected.headers,
          rowCount: inspected.rows.length,
          sample: inspected.rows.slice(0, 5),
          formulaCellCount: inspected.formulaCellCount,
          warnings: inspected.warnings,
        },
      },
      { status: 201 },
    )
  } catch (error) {
    if (error instanceof MigrationInputError)
      return NextResponse.json({ error: error.message }, { status: 422 })
    throw error
  }
}
