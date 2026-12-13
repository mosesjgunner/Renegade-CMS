import { describe, expect, it } from 'vitest'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import { exampleExtension } from '../../src/modules/extensions/example-extension'
import {
  ExtensionLifecycleService,
  InMemoryExtensionRecordStore,
  type ExtensionRecord,
  type ExtensionUpgradeHooks,
} from '../../src/modules/extensions/lifecycle'

const before = exampleExtension.manifest
const key = before.key
const next: ExtensionManifest = {
  ...before,
  version: '1.2.0',
  migrations: { owner: key, versions: ['1.1.0', '1.2.0'] },
}

async function open(store: InMemoryExtensionRecordStore) {
  const service = new ExtensionLifecycleService(
    {
      coreVersion: '0.1.0',
      schemaVersion: '1.0.0',
      grantedPermissions: before.permissions,
    },
    store,
  )
  service.discover({ manifest: before, source: 'local-deployment', trusted: true })
  await service.hydrate()
  return service
}

async function install(store: InMemoryExtensionRecordStore) {
  const service = await open(store)
  service.reviewPermissions(key, before.permissions)
  service.install(key)
  await service.enable(key)
  await service.flushPersistence()
  return service
}

describe('extension upgrade retry checkpoints', () => {
  it('reopens the old version and resumes at the failed step, not the completed step', async () => {
    const store = new InMemoryExtensionRecordStore()
    const service = await install(store)
    const completed: string[] = []
    let fail = true
    const hooks: ExtensionUpgradeHooks = {
      migrations: [
        {
          version: '1.1.0',
          replay: 'idempotent',
          up: async () => {
            completed.push('first')
          },
        },
        {
          version: '1.2.0',
          replay: 'idempotent',
          up: async () => {
            if (fail) throw new Error('fixture interruption')
            completed.push('second')
          },
        },
      ],
    }
    const interrupted = await service.upgrade(key, next, hooks)
    expect(interrupted.diagnostics[0]).toContain('fixture interruption')
    expect(interrupted.installedVersion).toBe(before.version)
    expect(interrupted.state).toBe('enabled')

    fail = false
    const restarted = await open(store)
    expect(restarted.records()[0].appliedMigrationVersions).toContain('1.1.0')
    expect(restarted.records()[0].installedVersion).toBe(before.version)
    expect((await restarted.upgrade(key, next, hooks)).installedVersion).toBe(next.version)
    await restarted.flushPersistence()
    expect(completed).toEqual(['first', 'second'])
    expect((await open(store)).records()[0].installedVersion).toBe(next.version)
  })

  it('passes the same effect identity after loss of the first checkpoint', async () => {
    class InterruptingStore extends InMemoryExtensionRecordStore {
      interrupted = false
      override async put(record: ExtensionRecord) {
        if (!this.interrupted && record.appliedMigrationVersions.includes('1.1.0')) {
          this.interrupted = true
          throw new Error('fixture checkpoint unavailable')
        }
        await super.put(record)
      }
    }
    const store = new InterruptingStore()
    const service = await install(store)
    const effects = new Set<string>()
    const calls: string[] = []
    const hooks: ExtensionUpgradeHooks = {
      migrations: ['1.1.0', '1.2.0'].map((version) => ({
        version,
        replay: 'idempotent',
        up: async (operationId) => {
          calls.push(operationId)
          effects.add(operationId)
        },
      })),
    }
    expect((await service.upgrade(key, next, hooks)).diagnostics[0]).toContain(
      'checkpoint unavailable',
    )
    expect(calls).toHaveLength(1)
    const restarted = await open(store)
    expect((await restarted.upgrade(key, next, hooks)).installedVersion).toBe(next.version)
    expect(calls).toHaveLength(3)
    expect(calls[0]).toBe(calls[1])
    expect(effects.size).toBe(2)
  })

  it('refuses an incomplete or unsafe durable plan before any step runs', async () => {
    const service = await install(new InMemoryExtensionRecordStore())
    let writes = 0
    const result = await service.upgrade(key, next, {
      migrations: [
        {
          version: '1.1.0',
          replay: 'idempotent',
          up: async () => {
            writes += 1
          },
        },
        {
          version: '1.2.0',
          up: async () => {
            writes += 1
          },
        },
      ],
    })
    expect(result.installedVersion).toBe(before.version)
    expect(result.diagnostics[0]).toContain('replay-safe runner')
    expect(writes).toBe(0)
  })
})
