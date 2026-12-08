import path from 'node:path'

import config from '@payload-config'
import { getPayload } from 'payload'
import { loadConfig } from '@/modules/core/config'
import { restoreBackupToFixtureTarget } from '@/modules/operations/backup'
import { isOperator } from '@/modules/operations/diagnostics'
import { checkRestoreCompatibility } from '@/modules/operations/guided-operations'

export const dynamic = 'force-dynamic'

/** Operator-only archive copy and checksum check. Does not restore a database or boot a site. */
export async function POST(request: Request) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!isOperator(auth.user))
    return Response.json({ error: 'Operator access required.' }, { status: 403 })
  const body = (await request.json().catch(() => null)) as { archiveDir?: unknown } | null
  const archiveDir = typeof body?.archiveDir === 'string' ? body.archiveDir.trim() : ''
  if (!archiveDir || !path.isAbsolute(archiveDir)) {
    return Response.json(
      { error: 'Give the full path of the backup folder to check.' },
      { status: 400 },
    )
  }
  const appConfig = loadConfig()
  const targetRoot = path.join(
    appConfig.storage.mediaDir,
    '.renegade',
    'fixture-restores',
    new Date().toISOString().replace(/[:.]/g, '-'),
  )
  try {
    const verification = await restoreBackupToFixtureTarget({ sourceRoot: archiveDir, targetRoot })
    const compatibilityError = checkRestoreCompatibility(verification.version, appConfig.version)
    return Response.json({
      verification,
      proof: 'archive-checksums-only',
      compatibilityError,
    })
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof Error
            ? error.message
            : 'The archive check failed. The backup was not changed and no live data was restored.',
      },
      { status: 422 },
    )
  }
}
