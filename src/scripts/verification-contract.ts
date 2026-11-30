/**
 * The canonical release gate (verify:release) is environment-pinned by
 * this contract plus the lockfile: `npm ci` installs exactly the
 * locked dependencies, the ffmpeg bundle is checksum-pinned per
 * binary, and the Playwright browser revision is pinned by the locked
 * @playwright/test version.
 *
 * Database requirement (RC4-03): the gate is verified against a
 * STOCK-CONFIGURED PostgreSQL — default max_locks_per_transaction
 * (64), default max_connections (100) — locally and in CI (whose
 * postgres service runs defaults). No raised server settings are
 * required or assumed; schema resets inside the gate bound their own
 * lock footprint (see reset-public-schema.ts). This closes the
 * RC4-02 CI failure in which a hand-raised local setting
 * (max_locks_per_transaction=512) masked a full-schema DROP that
 * exceeded the default lock table (SQLSTATE 53200).
 */
export type ReleaseVerificationEnvironment = {
  databaseUrl: string
  upgradeMigrationDatabaseUrl: string
}

export function releaseVerificationEnvironment(
  env: Record<string, string | undefined> = process.env,
): ReleaseVerificationEnvironment {
  const required = [
    'DATABASE_URL',
    'UPGRADE_MIGRATION_DATABASE_URL',
    'PAYLOAD_SECRET',
    'APP_URL',
    'SMOKE_TEST_TOKEN',
  ] as const
  const missing = required.filter((key) => !env[key])
  const invalid: string[] = [...missing]
  const databaseUrl = env.DATABASE_URL ?? ''
  const upgradeMigrationDatabaseUrl = env.UPGRADE_MIGRATION_DATABASE_URL ?? ''

  if (!isDedicatedDatabase(databaseUrl, '_release_acceptance')) invalid.push('DATABASE_URL')
  if (!isDedicatedDatabase(upgradeMigrationDatabaseUrl, '_upgrade_acceptance')) {
    invalid.push('UPGRADE_MIGRATION_DATABASE_URL')
  }
  if (databaseUrl && databaseUrl === upgradeMigrationDatabaseUrl) {
    invalid.push('DATABASE_URL and UPGRADE_MIGRATION_DATABASE_URL must be different')
  }
  if (env.SMOKE_TEST_TOKEN && env.SMOKE_TEST_TOKEN.length < 24) invalid.push('SMOKE_TEST_TOKEN')
  if (env.PAYLOAD_SECRET && env.PAYLOAD_SECRET.length < 32) invalid.push('PAYLOAD_SECRET')
  if (env.NODE_ENV === 'production')
    invalid.push('NODE_ENV must not be production for guarded smoke routes')

  if (invalid.length) {
    throw new Error(
      `Release verification configuration is invalid: ${[...new Set(invalid)].join(', ')}. ` +
        'Use disposable PostgreSQL databases named *_release_acceptance and *_upgrade_acceptance.',
    )
  }

  return { databaseUrl, upgradeMigrationDatabaseUrl }
}

export function isDedicatedDatabase(url: string, suffix: string): boolean {
  try {
    return (
      /^postgres(ql)?:$/.test(new URL(url).protocol) &&
      new URL(url).pathname.replace(/^\//, '').endsWith(suffix)
    )
  } catch {
    return false
  }
}
