/**
 * RC4-02 helper: apply all migrations to an rc402_* scratch database.
 *
 * Exists for the same reason as src/scripts/pod19-migrate-scratch.ts:
 * Payload's migration runner uses dynamicImport, which fails under
 * vitest's ESM interop in this repo, so scratch migration runs under
 * tsx. scripts/rc402-backup-restore-proof.sh runs this against the
 * scratch source env before seeding.
 *
 * Refuses to run against any database whose name does not contain
 * "rc402" — scratch databases only, never the shared acceptance DB.
 */
import { getPayload } from 'payload'

import config from '../payload.config'

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL ?? ''
  if (!databaseUrl.includes('rc402')) {
    throw new Error(
      `rc402-migrate-scratch refuses a non-rc402 database: ${databaseUrl.replace(/:[^:@/]+@/, ':***@')}`,
    )
  }
  const payload = await getPayload({ config })
  await payload.db.migrate()
  console.log('rc402-migrate-scratch: migrations applied')
  await payload.db.destroy?.()
  // Payload keeps pools/timers alive after destroy; exit explicitly
  // (the repo's own tsx migration scripts do the same).
  process.exit(0)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
