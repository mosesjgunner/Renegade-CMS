import { describe, expect, it } from 'vitest'
import { GRANT_CATALOGUE_V1 } from '../../src/modules/extensions/contract-v1'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import { DEPLOYMENT_GRANT_POLICY } from '../../src/modules/extensions/discovery'
import {
  ExtensionLifecycleService,
  InMemoryExtensionRecordStore,
  extensionManifestDigest,
  type ExtensionRecord,
  type ExtensionRecordStore,
} from '../../src/modules/extensions/lifecycle'
import { PayloadExtensionRecordStore } from '../../src/modules/extensions/payload-store'

const manifest = (
  key: `${string}.${string}`,
  overrides: Partial<ExtensionManifest> = {},
): ExtensionManifest => ({
  key,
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
  migrations: { owner: key, versions: [] },
  failureMode: 'degraded',
  dataOwner: key,
  exportOwner: key,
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
  ...overrides,
})

const CATALOGUE_KEYS = GRANT_CATALOGUE_V1.map((entry) => entry.key)

const makeService = (
  store?: ExtensionRecordStore,
  environment: {
    coreVersion?: string
    grantedPermissions?: readonly string[]
    grantCatalogue?: readonly string[]
  } = {},
  options?: { lock?: { withLock<T>(key: string, run: () => Promise<T>): Promise<T> } },
) =>
  new ExtensionLifecycleService(
    {
      coreVersion: environment.coreVersion ?? '0.1.0',
      schemaVersion: '1.0.0',
      grantedPermissions: environment.grantedPermissions ?? [],
      grantCatalogue: environment.grantCatalogue,
      now: () => '2026-12-26T00:00:00.000Z',
    },
    store,
    options,
  )

const storedRecord = async (store: InMemoryExtensionRecordStore, key: string) =>
  (await store.loadAll()).find((record) => record.manifest.key === key)

describe('A02 lifecycle truth — effective state is re-derived, never read back raw', () => {
  it('repairs the A00 §8.5 reproduction: a persisted enabled record revalidates to incompatible after a compatibility change', async () => {
    const store = new InMemoryExtensionRecordStore()
    const candidate = {
      manifest: manifest('example.health-check', { provides: ['grammar.local.check'] }),
      source: 'local-deployment' as const,
      trusted: true,
      hooks: { health: async () => ({ status: 'healthy' as const }) },
    }
    const first = makeService(store)
    first.discover(candidate)
    first.install('example.health-check')
    await first.enable('example.health-check')
    await first.flushPersistence()
    expect((await storedRecord(store, 'example.health-check'))?.state).toBe('enabled')

    // Compatibility change: a new service whose core no longer matches.
    const second = makeService(store, { coreVersion: '99.0.0' })
    second.discover(candidate)
    await second.hydrate()
    const record = second.records().find((item) => item.manifest.key === 'example.health-check')
    expect(record?.state).toBe('incompatible')
    // Diagnostics are recomputed and preserved — not wiped, as in A00 §8.5.
    expect(record?.diagnostics.join(' ')).toContain('incompatible with core version')
    expect(second.capabilities('example.health-check')).toEqual([])
    // A successful health probe cannot resurrect it.
    expect((await second.checkHealth('example.health-check')).state).toBe('incompatible')
    // The correction is persisted, so a third service sees the same truth.
    const third = makeService(store, { coreVersion: '99.0.0' })
    third.discover(candidate)
    await third.hydrate()
    expect(
      third.records().find((item) => item.manifest.key === 'example.health-check')?.state,
    ).toBe('incompatible')
  })

  it('keeps a disabled extension disabled across a restart, and a health probe does not enable it', async () => {
    const store = new InMemoryExtensionRecordStore()
    let probes = 0
    const candidate = {
      manifest: manifest('example.toggle'),
      source: 'local-deployment' as const,
      trusted: true,
      hooks: {
        health: async () => {
          probes += 1
          return { status: 'healthy' as const }
        },
      },
    }
    const first = makeService(store)
    first.discover(candidate)
    first.install('example.toggle')
    await first.enable('example.toggle')
    await first.disable('example.toggle')
    await first.flushPersistence()

    const second = makeService(store)
    second.discover(candidate)
    await second.hydrate()
    expect(second.records().find((item) => item.manifest.key === 'example.toggle')?.state).toBe(
      'disabled',
    )
    expect((await second.checkHealth('example.toggle')).state).toBe('disabled')
    expect(probes).toBe(0)
    expect(second.capabilities('example.toggle')).toEqual([])
  })

  it('does not surface a persisted record whose package is missing from discovery', async () => {
    const store = new InMemoryExtensionRecordStore()
    const first = makeService(store)
    first.discover({
      manifest: manifest('example.gone'),
      source: 'local-deployment',
      trusted: true,
    })
    first.install('example.gone')
    await first.enable('example.gone')
    await first.flushPersistence()

    const second = makeService(store)
    await second.hydrate()
    expect(second.records().find((item) => item.manifest.key === 'example.gone')).toBeUndefined()
  })

  it('demotes an enabled extension at hydrate when its grant is revoked from deployment policy', async () => {
    const store = new InMemoryExtensionRecordStore()
    const candidate = {
      manifest: manifest('example.needs-grant', {
        permissions: ['connections.manage'],
        provides: ['grammar.local.check'],
      }),
      source: 'local-deployment' as const,
      trusted: true,
    }
    const first = makeService(store, { grantedPermissions: ['connections.manage'] })
    first.discover(candidate)
    first.reviewPermissions('example.needs-grant', ['connections.manage'])
    first.install('example.needs-grant')
    await first.enable('example.needs-grant')
    await first.flushPersistence()
    expect((await storedRecord(store, 'example.needs-grant'))?.state).toBe('enabled')

    const revoked = makeService(store, { grantedPermissions: [] })
    revoked.discover(candidate)
    await revoked.hydrate()
    const record = revoked.records().find((item) => item.manifest.key === 'example.needs-grant')
    expect(record?.state).toBe('disabled')
    expect(record?.diagnostics.join(' ')).toContain('permission denied: connections.manage')
    expect(revoked.capabilities('example.needs-grant')).toEqual([])
  })

  it('demotes an enabled extension when the manifest bytes change after the recorded review (digest mismatch)', async () => {
    const store = new InMemoryExtensionRecordStore()
    const original = manifest('example.tampered', { permissions: ['content.read'] })
    const first = makeService(store, { grantedPermissions: ['content.read'] })
    first.discover({ manifest: original, source: 'local-deployment', trusted: true })
    first.reviewPermissions('example.tampered', ['content.read'])
    first.install('example.tampered')
    await first.enable('example.tampered')
    await first.flushPersistence()

    // The package on disk no longer matches the manifest that was reviewed.
    const persisted = await storedRecord(store, 'example.tampered')
    await store.put({ ...persisted!, manifest: { ...original, version: '1.0.1' } })

    const second = makeService(store, { grantedPermissions: ['content.read'] })
    second.discover({ manifest: original, source: 'local-deployment', trusted: true })
    await second.hydrate()
    const record = second.records().find((item) => item.manifest.key === 'example.tampered')
    expect(record?.state).toBe('disabled')
    expect(record?.diagnostics.join(' ')).toContain('no longer granted and reviewed')
  })

  it('passes a persisted discovered record through hydration without exposing capabilities', async () => {
    const store = new InMemoryExtensionRecordStore()
    const raw: ExtensionRecord = {
      manifest: manifest('example.dormant', { provides: ['grammar.local.check'] }),
      source: 'local-deployment',
      state: 'discovered',
      diagnostics: [],
      permissionsReviewed: [],
      grantedPermissions: [],
      candidateDigest: null,
      approvedDigest: null,
      candidateReview: null,
      previousRelease: null,
      reviewedBy: null,
      reviewedAt: null,
      generation: 0,
      appliedMigrationVersions: [],
      installedVersion: null,
      restartRequired: false,
      health: null,
      installedAt: null,
      updatedVersion: null,
      config: {},
      lastExportAt: null,
    }
    await store.put(raw)
    const service = makeService(store)
    service.discover({
      manifest: raw.manifest,
      source: 'local-deployment',
      trusted: true,
    })
    await service.hydrate()
    expect(service.records().find((item) => item.manifest.key === 'example.dormant')?.state).toBe(
      'discovered',
    )
    expect(service.capabilities('example.dormant')).toEqual([])
  })
})

describe('A02 lifecycle truth — recorded review replaces the wholesale auto-grant', () => {
  it('grants nothing at discovery: requested permissions are not grants', () => {
    const service = makeService(undefined, { grantedPermissions: ['connections.manage'] })
    const record = service.discover({
      manifest: manifest('example.needs-grant', { permissions: ['connections.manage'] }),
      source: 'local-deployment',
      trusted: true,
    })
    expect(record.grantedPermissions).toEqual([])
    expect(record.permissionsReviewed).toEqual([])
  })

  it('requires an explicit recorded review before install, binds it to the manifest digest, and records the reviewer', () => {
    const service = makeService(undefined, {
      grantedPermissions: ['connections.manage'],
      grantCatalogue: CATALOGUE_KEYS,
    })
    const target = manifest('example.needs-grant', { permissions: ['connections.manage'] })
    service.discover({ manifest: target, source: 'local-deployment', trusted: true })

    const refused = service.install('example.needs-grant')
    expect(refused.state).toBe('incompatible')
    expect(refused.diagnostics.join(' ')).toContain('permission not reviewed: connections.manage')

    service.reviewPermissions('example.needs-grant', [])
    expect(service.install('example.needs-grant').state).toBe('incompatible')

    const reviewed = service.reviewPermissions(
      'example.needs-grant',
      ['connections.manage'],
      'operator-1',
    )
    expect(reviewed.approvedDigest).toBe(extensionManifestDigest(target))
    expect(reviewed.candidateDigest).toBe(extensionManifestDigest(target))
    expect(reviewed.reviewedBy).toBe('operator-1')
    expect(reviewed.reviewedAt).toBe('2026-12-26T00:00:00.000Z')
    expect(reviewed.grantedPermissions).toEqual(['connections.manage'])

    const installed = service.install('example.needs-grant')
    expect(installed.state).toBe('installed')
    expect(installed.grantedPermissions).toEqual(['connections.manage'])
  })

  it('keeps deployment policy as the ceiling: a review cannot grant what policy does not allow', () => {
    const service = makeService(undefined, {
      grantedPermissions: ['connections.manage'],
      grantCatalogue: CATALOGUE_KEYS,
    })
    service.discover({
      manifest: manifest('example.exporter', { permissions: ['data.export'] }),
      source: 'local-deployment',
      trusted: true,
    })
    service.reviewPermissions('example.exporter', ['data.export'])
    const refused = service.install('example.exporter')
    expect(refused.state).toBe('incompatible')
    expect(refused.diagnostics.join(' ')).toContain('permission denied: data.export')
  })

  it('refuses to grant a permission outside the frozen catalogue when catalogue enforcement is on', () => {
    const service = makeService(undefined, {
      grantedPermissions: ['evil.exfil'],
      grantCatalogue: CATALOGUE_KEYS,
    })
    service.discover({
      manifest: manifest('example.evil', { permissions: ['evil.exfil'] }),
      source: 'local-deployment',
      trusted: true,
    })
    service.reviewPermissions('example.evil', ['evil.exfil'])
    const refused = service.install('example.evil')
    expect(refused.state).toBe('incompatible')
    expect(refused.diagnostics.join(' ')).toContain('permission denied: evil.exfil')
  })

  it('deployment grant policy is an explicit catalogue list, not derived from manifest requests', () => {
    for (const key of DEPLOYMENT_GRANT_POLICY) {
      expect(CATALOGUE_KEYS, key).toContain(key)
    }
    // The in-tree set's only manifest request today is connections.manage;
    // the policy names the operator-plane grants explicitly.
    expect(DEPLOYMENT_GRANT_POLICY).toContain('connections.manage')
  })
})

describe('A02 lifecycle truth — the record store fails closed at floor', () => {
  class UnregisteredStore implements ExtensionRecordStore {
    async loadAll(): Promise<readonly ExtensionRecord[]> {
      throw new Error("The collection with slug extension-records can't be found.")
    }
    async put(): Promise<void> {
      throw new Error("The collection with slug extension-records can't be found.")
    }
    async remove(): Promise<void> {
      throw new Error("The collection with slug extension-records can't be found.")
    }
  }

  it('hydrates safely and refuses persistence-backed mutation instead of throwing', async () => {
    const service = makeService(new UnregisteredStore())
    service.discover({
      manifest: manifest('example.health-check', { provides: ['grammar.local.check'] }),
      source: 'local-deployment',
      trusted: true,
    })
    await expect(service.hydrate()).resolves.toBeDefined()
    const record = service.records().find((item) => item.manifest.key === 'example.health-check')
    expect(record?.state).toBe('compatible')
    const installed = service.install('example.health-check')
    expect(installed.diagnostics.join(' ')).toContain('record store unavailable')
    await expect(service.flushPersistence()).resolves.toBeUndefined()
    expect(service.capabilities('example.health-check')).toEqual([])
  })

  it('the Payload store reports an unregistered collection as unavailable instead of throwing from loadAll', async () => {
    const payload = {
      find: async () => {
        throw new Error("The collection with slug extension-records can't be found.")
      },
    }
    const store = new PayloadExtensionRecordStore(payload)
    await expect(store.loadAll()).resolves.toEqual([])
    expect(store.unavailableReason()).toContain('extension-records')
  })
})

describe('A02 lifecycle truth — serialized activation, fencing, checkpoints', () => {
  it('races two workers on one activation: hooks run once, one writer commits, settings survive', async () => {
    const store = new InMemoryExtensionRecordStore()
    let migrateCalls = 0
    let enableCalls = 0
    const candidate = {
      manifest: manifest('example.race', {
        permissions: ['content.read'],
        migrations: { owner: 'example.race', versions: ['1.0.0'] },
      }),
      source: 'local-deployment' as const,
      trusted: true,
      hooks: {
        migrate: async () => {
          migrateCalls += 1
          await new Promise((resolve) => setTimeout(resolve, 25))
        },
        onEnable: async () => {
          enableCalls += 1
        },
      },
    }
    const workerA = makeService(store, { grantedPermissions: ['content.read'] })
    workerA.discover(candidate)
    workerA.reviewPermissions('example.race', ['content.read'])
    workerA.install('example.race')
    await workerA.flushPersistence()

    const workerB = makeService(store, { grantedPermissions: ['content.read'] })
    workerB.discover(candidate)
    await workerB.hydrate()

    const [resultA, resultB] = await Promise.all([
      workerA.enable('example.race'),
      workerB.enable('example.race'),
    ])
    expect(resultA.state).toBe('enabled')
    expect(resultB.state).toBe('enabled')
    expect(migrateCalls).toBe(1)
    expect(enableCalls).toBe(1)
    await workerA.flushPersistence()
    await workerB.flushPersistence()
    const persisted = await storedRecord(store, 'example.race')
    expect(persisted?.state).toBe('enabled')
    expect(persisted?.appliedMigrationVersions).toEqual(['1.0.0'])
    expect(persisted?.permissionsReviewed).toEqual(['content.read'])
    expect(persisted?.grantedPermissions).toEqual(['content.read'])
  })

  it('fences a stale activation: when another writer commits first, the stale upgrade is discarded', async () => {
    const store = new InMemoryExtensionRecordStore()
    const v1 = manifest('example.fence', {
      migrations: { owner: 'example.fence', versions: ['1.0.0'] },
    })
    const setup = makeService(store)
    setup.discover({ manifest: v1, source: 'local-deployment', trusted: true })
    setup.install('example.fence')
    await setup.enable('example.fence')
    await setup.flushPersistence()

    let releaseMigration!: () => void
    let migrationStarted!: () => void
    const gate = new Promise<void>((resolve) => (releaseMigration = resolve))
    const started = new Promise<void>((resolve) => (migrationStarted = resolve))
    const ran: string[] = []
    const v2 = manifest('example.fence', {
      version: '1.2.0',
      migrations: { owner: 'example.fence', versions: ['1.0.0', '1.1.0', '1.2.0'] },
    })

    const workerA = makeService(store)
    workerA.discover({ manifest: v1, source: 'local-deployment', trusted: true })
    await workerA.hydrate()
    const upgradePromise = workerA.upgrade('example.fence', v2, {
      migrations: [
        {
          version: '1.1.0',
          replay: 'idempotent',
          up: async () => {
            ran.push('1.1.0')
            migrationStarted()
            await gate
          },
        },
        {
          version: '1.2.0',
          replay: 'idempotent',
          up: async () => {
            ran.push('1.2.0')
          },
        },
      ],
    })
    await started

    // A second writer (its own lock domain — e.g. another process) commits
    // a disable while worker A's migration is in flight.
    const noLock = { withLock: async <T>(_key: string, run: () => Promise<T>) => run() }
    const workerB = makeService(store, {}, { lock: noLock })
    workerB.discover({ manifest: v1, source: 'local-deployment', trusted: true })
    await workerB.hydrate()
    await workerB.disable('example.fence')
    await workerB.flushPersistence()

    releaseMigration()
    const result = await upgradePromise
    expect(result.state).toBe('disabled')
    expect(result.installedVersion).toBe('1.0.0')
    expect(result.diagnostics.join(' ')).toContain('superseded')
    expect(ran).toEqual(['1.1.0'])
    const persisted = await storedRecord(store, 'example.fence')
    expect(persisted?.state).toBe('disabled')
    expect(persisted?.installedVersion).toBe('1.0.0')
    expect(persisted?.appliedMigrationVersions).not.toContain('1.1.0')
  })

  it('interrupts a migration mid-upgrade: checkpoints and settings persist, resume runs only the remaining step', async () => {
    const store = new InMemoryExtensionRecordStore()
    const v1 = manifest('example.checkpoint', {
      permissions: ['content.read'],
      migrations: { owner: 'example.checkpoint', versions: ['1.0.0'] },
    })
    const first = makeService(store, { grantedPermissions: ['content.read'] })
    first.discover({ manifest: v1, source: 'local-deployment', trusted: true })
    first.reviewPermissions('example.checkpoint', ['content.read'])
    first.install('example.checkpoint')
    await first.enable('example.checkpoint')
    await first.flushPersistence()
    const generationBefore = (await storedRecord(store, 'example.checkpoint'))?.generation ?? 0

    const v2 = manifest('example.checkpoint', {
      version: '1.2.0',
      permissions: ['content.read'],
      migrations: { owner: 'example.checkpoint', versions: ['1.0.0', '1.1.0', '1.2.0'] },
    })
    const calls: string[] = []
    let failSecond = true
    const hooks = {
      migrations: [
        {
          version: '1.1.0',
          replay: 'idempotent' as const,
          up: async () => {
            calls.push('1.1.0')
          },
        },
        {
          version: '1.2.0',
          replay: 'idempotent' as const,
          up: async () => {
            if (failSecond) throw new Error('fixture interruption')
            calls.push('1.2.0')
          },
        },
      ],
    }
    const interrupted = await first.upgrade('example.checkpoint', v2, hooks)
    expect(interrupted.state).toBe('enabled')
    expect(interrupted.installedVersion).toBe('1.0.0')
    expect(interrupted.appliedMigrationVersions).toContain('1.1.0')
    expect(interrupted.appliedMigrationVersions).not.toContain('1.2.0')
    await first.flushPersistence()

    // Restart: the checkpoint, the review and the grants all survive.
    const restarted = makeService(store, { grantedPermissions: ['content.read'] })
    restarted.discover({ manifest: v1, source: 'local-deployment', trusted: true })
    await restarted.hydrate()
    const reopened = restarted.records().find((item) => item.manifest.key === 'example.checkpoint')
    expect(reopened?.state).toBe('enabled')
    expect(reopened?.appliedMigrationVersions).toContain('1.1.0')
    expect(reopened?.permissionsReviewed).toEqual(['content.read'])
    expect(reopened?.grantedPermissions).toEqual(['content.read'])
    expect(reopened?.generation).toBeGreaterThan(generationBefore)

    failSecond = false
    const completed = await restarted.upgrade('example.checkpoint', v2, hooks)
    expect(completed.installedVersion).toBe('1.2.0')
    expect(calls).toEqual(['1.1.0', '1.2.0'])
    expect(completed.approvedDigest).toBe(extensionManifestDigest(v2))
    expect(completed.candidateDigest).toBe(extensionManifestDigest(v2))
  })
})
