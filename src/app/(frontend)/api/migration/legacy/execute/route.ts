import { readLegacyRequest } from '@/modules/portability/legacy-migration'
import { tryWithExecutionLock } from '@/modules/operations/execution-lock'
import { canMigrateLegacySite } from '@/modules/portability/legacy-migration/access'
import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import {
  executeLegacyMigration,
  PayloadLegacyMigrationStore,
  type LegacyMigrationOptions,
  type LegacySitePackage,
} from '@/modules/portability/legacy-migration'

const staff = (user: { role?: string } | null | undefined) =>
  user?.role === 'owner' || user?.role === 'administrator' || user?.role === 'staff'

export async function POST(request: Request) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!staff(auth.user)) {
    return NextResponse.json({ error: 'Legacy migration requires staff access.' }, { status: 403 })
  }

  let body: {
    pkg?: LegacySitePackage
    options?: Partial<LegacyMigrationOptions>
    runId?: string
  }

  try {
    body = await readLegacyRequest(request)
  } catch {
    return NextResponse.json({ error: 'Invalid or oversized migration request.' }, { status: 400 })
  }
  if (typeof body.pkg?.wxr !== 'string' || !body.pkg.wxr) {
    return NextResponse.json({ error: 'Legacy package with WXR is required.' }, { status: 400 })
  }

  if (
    !(await canMigrateLegacySite(
      payload,
      auth.user,
      body.options?.targetSiteId,
      body.options?.targetSiteMode !== 'existing-site',
    ))
  ) {
    return NextResponse.json(
      { error: 'Migration requires all-sites author authority; creating sites requires an owner.' },
      { status: 403 },
    )
  }
  const store = new PayloadLegacyMigrationStore(payload, auth.user ?? undefined)
  const options: LegacyMigrationOptions = {
    actorId: String(auth.user?.id ?? 'staff'),
    targetSiteMode: body.options?.targetSiteMode ?? 'new-isolated-site',
    targetSiteId: body.options?.targetSiteId,
    newSiteName: body.options?.newSiteName,
    newSiteSlug: body.options?.newSiteSlug,
    themeId: body.options?.themeId ?? 'neutral-starter',
    remoteMediaDownloadAllowed: body.options?.remoteMediaDownloadAllowed ?? false,
    dryRun: false,
    autoActivate: false,
    rejectDuplicates: body.options?.rejectDuplicates ?? false,
  }

  try {
    const pkg = body.pkg
    if (typeof pkg.wxr === 'string' && pkg.wxr.trimStart().startsWith('{')) {
      if (
        body.runId !== undefined &&
        (typeof body.runId !== 'string' || !/^mig-[a-f0-9-]{12}$/.test(body.runId))
      )
        return NextResponse.json({ error: 'Invalid snapshot run ID.' }, { status: 400 })
      const result = await tryWithExecutionLock(payload, 'legacy-rest-snapshot-import', () =>
        executeLegacyMigration(pkg, store, options, body.runId),
      )
      if (!result.acquired)
        return NextResponse.json(
          { error: 'A REST snapshot import is running. Retry after it finishes.' },
          { status: 409 },
        )
      return NextResponse.json(result.value, {
        status: result.value.stage === 'failed' ? 422 : 200,
      })
    }
    const report = await executeLegacyMigration(pkg, store, options, body.runId)
    return NextResponse.json(report, { status: report.stage === 'failed' ? 422 : 200 })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 422 },
    )
  }
}
