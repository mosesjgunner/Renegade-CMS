/**
 * HARD-09 helper: apply all migrations to a hard09_* scratch database.
 *
 * Exists for the same reason as src/scripts/rc402-migrate-scratch.ts:
 * Payload's migration runner uses dynamicImport, which fails under
 * vitest's ESM interop in this repo, so scratch migration runs under
 * tsx. scripts/hard09-dr-proof.sh runs this against the scratch
 * source env before seeding.
 *
 * Refuses to run against any database whose name does not contain
 * "hard09" — scratch databases only, never the shared acceptance DB.
 */
import { getPayload } from 'payload'

import config from '../payload.config'

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL ?? ''
  if (!databaseUrl.includes('hard09')) {
    throw new Error(
      `hard09-migrate-scratch refuses a non-hard09 database: ${databaseUrl.replace(/:[^:@/]+@/, ':***@')}`,
    )
  }
  const payload = await getPayload({ config })
  await payload.db.migrate()
  console.log('hard09-migrate-scratch: migrations applied')
  await payload.db.destroy?.()
  process.exit(0)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
