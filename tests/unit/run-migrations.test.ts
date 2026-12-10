import { describe, expect, it } from 'vitest'

import { boundedMigrationDatabaseUrl, parseLockTimeoutMs } from '../../src/scripts/run-migrations'

describe('boundedMigrationDatabaseUrl (HARD-08, F8-1)', () => {
  it('appends startup options to a bare connection string', () => {
    const { url, bounded } = boundedMigrationDatabaseUrl(
      'postgresql://renegade:secret@postgres:5432/renegade',
      60_000,
    )
    expect(bounded).toBe(true)
    const parsed = new URL(url)
    expect(parsed.searchParams.get('options')).toBe('-c lock_timeout=60000')
    expect(parsed.hostname).toBe('postgres')
    expect(parsed.pathname).toBe('/renegade')
  })

  it('appends with & when the URL already has a query string', () => {
    const { url, bounded } = boundedMigrationDatabaseUrl(
      'postgresql://renegade:secret@postgres:5432/renegade?sslmode=require',
      5_000,
    )
    expect(bounded).toBe(true)
    const parsed = new URL(url)
    expect(parsed.searchParams.get('sslmode')).toBe('require')
    expect(parsed.searchParams.get('options')).toBe('-c lock_timeout=5000')
  })

  it('respects an operator-provided options parameter untouched', () => {
    const raw =
      'postgresql://renegade:secret@postgres:5432/renegade?options=-c%20lock_timeout%3D1234'
    const { url, bounded } = boundedMigrationDatabaseUrl(raw, 60_000)
    expect(bounded).toBe(false)
    expect(url).toBe(raw)
  })
})

describe('parseLockTimeoutMs (HARD-08, F8-1)', () => {
  it('defaults to 60000 when unset or empty', () => {
    expect(parseLockTimeoutMs(undefined)).toBe(60_000)
    expect(parseLockTimeoutMs('')).toBe(60_000)
  })

  it('accepts the range boundaries', () => {
    expect(parseLockTimeoutMs('1000')).toBe(1_000)
    expect(parseLockTimeoutMs('600000')).toBe(600_000)
    expect(parseLockTimeoutMs('45000')).toBe(45_000)
  })

  it('refuses malformed and out-of-range values', () => {
    for (const bad of ['abc', '60.5', '-5', '0', '999', '600001', ' 5000']) {
      expect(() => parseLockTimeoutMs(bad)).toThrow(/RENEGADE_MIGRATE_LOCK_TIMEOUT_MS/)
    }
  })
})
