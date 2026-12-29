import { tryWithExecutionLock } from '@/modules/operations/execution-lock'
import { canMigrateLegacySite } from '@/modules/portability/legacy-migration/access'
import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import {
  activateLegacyMigration,
  PayloadLegacyMigrationStore,
} from '@/modules/portability/legacy-migration'

const staff = (user: { role?: string } | null | undefined) =>
  user?.role === 'owner' || user?.role === 'administrator' || user?.role === 'staff'

export async function POST(request: Request, { params }: { params: Promise<{ runId: string }> }) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!staff(auth.user)) {
    return NextResponse.json(
      { error: 'Legacy migration activation requires staff access.' },
      { status: 403 },
    )
  }

  const { runId } = await params
  const store = new PayloadLegacyMigrationStore(payload, auth.user ?? undefined)
  const existing = await store.getMigrationRun(runId)
  if (!existing) return NextResponse.json({ error: 'Migration run not found.' }, { status: 404 })
  if (!(await canMigrateLegacySite(payload, auth.user, existing.siteId)))
    return NextResponse.json({ error: 'Migration site access denied.' }, { status: 403 })

  try {
    if (existing.sourceFormat === 'wordpress-rest-snapshot') {
      const result = await tryWithExecutionLock(payload, 'legacy-rest-snapshot-import', () =>
        activateLegacyMigration(runId, store, String(auth.user?.id ?? 'staff')),
      )
      if (!result.acquired)
        return NextResponse.json(
          { error: 'A REST snapshot operation is running. Retry after it finishes.' },
          { status: 409 },
        )
      return NextResponse.json(result.value)
    }
    const report = await activateLegacyMigration(runId, store, String(auth.user?.id ?? 'staff'))
    return NextResponse.json(report, { status: 200 })
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    )
  }
}
