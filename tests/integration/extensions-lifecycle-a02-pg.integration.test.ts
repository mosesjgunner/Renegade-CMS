/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A02: cross-process activation locking against REAL
// PostgreSQL. Two lifecycle services, each with its own
// PayloadExtensionRecordStore over one Payload instance, race a single
// activation; the store's session-level pg_advisory_lock (one pooled
// connection per activation) must serialize them so the migration hook
// runs exactly once and one writer commits.
//
// Requires a disposable, migrations-built database; the suite is skipped
// unless A02_PG_URL names one (database name must end in
// _release_acceptance, the repo's fixture-safety convention):
//   A02_PG_URL=postgresql://postgres@127.0.0.1:54329/a02_release_acceptance \
//   DATABASE_URL=$A02_PG_URL npx vitest run tests/integration/extensions-lifecycle-a02-pg.integration.test.ts
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import { ExtensionLifecycleService } from '../../src/modules/extensions/lifecycle'
import { PayloadExtensionRecordStore } from '../../src/modules/extensions/payload-store'

const pgUrl = process.env.A02_PG_URL

const manifest: ExtensionManifest = {
  key: 'example.pg-race',
  version: '1.0.0',
  family: 'module',
  compatibleCore: '^0.1.0',
  compatibleSchema: '^1.0.0',
  dependencies: [],
  conflicts: [],
  provides: [],
  requires: [],
  permissions: [],
  configSchema: { version: 1, jsonSchema: {} },
  migrations: { owner: 'example.pg-race', versions: ['1.0.0'] },
  failureMode: 'degraded',
  dataOwner: 'example.pg-race',
  exportOwner: 'example.pg-race',
  retention: 'module-owned',
  uninstall: 'retain',
  budget: {
    baseline: 'none',
    peak: 'none',
    separateWorker: false,
    externalProvider: false,
    concurrency: 1,
    degradedMode: 'unavailable',
  },
}

describe.skipIf(!pgUrl)('A02 PostgreSQL advisory-lock activation', () => {
  let payload: Payload

  beforeAll(async () => {
    if (!pgUrl!.endsWith('_release_acceptance'))
      throw new Error('A02_PG_URL must name a dedicated *_release_acceptance database.')
    payload = await getPayload({ config })
  }, 180_000)

  afterAll(async () => {
    const store = new PayloadExtensionRecordStore(payload)
    await store.remove('example.pg-race').catch(() => undefined)
  }, 60_000)

  it('serializes two workers racing one activation: migration runs once, one generation chain commits', async () => {
    let migrateCalls = 0
    const candidate = {
      manifest,
      source: 'local-deployment' as const,
      trusted: true,
      hooks: {
        migrate: async () => {
          migrateCalls += 1
          await new Promise((resolve) => setTimeout(resolve, 50))
        },
      },
    }
    const environment = {
      coreVersion: '0.1.0',
      schemaVersion: '1.0.0',
      grantedPermissions: [] as readonly string[],
    }
    const storeA = new PayloadExtensionRecordStore(payload)
    const storeB = new PayloadExtensionRecordStore(payload)
    const workerA = new ExtensionLifecycleService(environment, storeA)
    workerA.discover(candidate)
    workerA.install('example.pg-race')
    await workerA.flushPersistence()

    const workerB = new ExtensionLifecycleService(environment, storeB)
    workerB.discover(candidate)
    await workerB.hydrate()

    const [resultA, resultB] = await Promise.all([
      workerA.enable('example.pg-race'),
      workerB.enable('example.pg-race'),
    ])
    expect(resultA.state).toBe('enabled')
    expect(resultB.state).toBe('enabled')
    expect(migrateCalls).toBe(1)

    const persisted = (await storeA.loadAll()).find(
      (record) => record.manifest.key === 'example.pg-race',
    )
    expect(persisted?.state).toBe('enabled')
    expect(persisted?.appliedMigrationVersions).toEqual(['1.0.0'])
    expect(persisted?.generation).toBeGreaterThan(0)
  }, 180_000)
})
