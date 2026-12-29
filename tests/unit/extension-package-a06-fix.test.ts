import { describe, expect, it } from 'vitest'

import { GRANT_CATALOGUE_V1 } from '../../src/modules/extensions/contract-v1'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import {
  ExtensionLifecycleService,
  InMemoryExtensionRecordStore,
  extensionManifestDigest,
  type DiscoveredExtension,
  type ExtensionRecord,
} from '../../src/modules/extensions/lifecycle'

/**
 * EXTENSION-PRO A06-fix — the lifecycle half of the B07 F-07 repair.
 *
 * A staged successor is a PENDING candidate: the installed release
 * stays the activation candidate every path judges, a review recorded
 * while a successor is staged binds the successor (in its own field),
 * the upgrade gate demands that binding, and a rollback restores the
 * stashed release. Every step rebuilds the service and rehydrates from
 * the store, exactly as the admin route composes it per request.
 */

const CATALOGUE = GRANT_CATALOGUE_V1.map((entry) => entry.key)
const KEY = 'example.ledger'

const manifestFor = (version: string): ExtensionManifest =>
  ({
    key: KEY,
    version,
    contractVersion: 1,
    family: 'module',
    compatibleCore: '^0.1.0',
    compatibleSchema: '^1.0.0',
    dependencies: [],
    conflicts: [],
    provides: [],
    requires: [],
    permissions: ['content.read'],
    configSchema: { version: 1, jsonSchema: { type: 'object', additionalProperties: false } },
    migrations: { owner: KEY, versions: [] },
    failureMode: 'degraded',
    dataOwner: KEY,
    exportOwner: KEY,
    retention: 'module-owned',
    uninstall: 'retain',
    budget: {
      baseline: 'one supervised worker',
      peak: 'burst',
      separateWorker: true,
      externalProvider: false,
      concurrency: 2,
      degradedMode: 'unavailable',
    },
  }) as ExtensionManifest

const P = manifestFor('0.1.0')
const P1 = manifestFor('0.2.0')

const candidate = (manifest: ExtensionManifest): DiscoveredExtension => ({
  manifest,
  source: 'trusted-package',
  trusted: true,
  hooks: {},
})

/** Rebuild the service the way the route does per request: discover, then hydrate. */
const open = async (store: InMemoryExtensionRecordStore, staged: ExtensionManifest) => {
  const service = new ExtensionLifecycleService(
    {
      coreVersion: '0.1.0',
      schemaVersion: '1.0.0',
      grantedPermissions: CATALOGUE,
      grantCatalogue: CATALOGUE,
    },
    store,
  )
  service.discover(candidate(staged))
  await service.hydrate()
  return service
}

const recordOf = (service: ExtensionLifecycleService): ExtensionRecord =>
  service.records().find((entry) => entry.manifest.key === KEY)!

const installEnabled = async (store: InMemoryExtensionRecordStore) => {
  const service = await open(store, P)
  service.reviewPermissions(KEY, ['content.read'], 'operator-1')
  service.install(KEY)
  const enabled = await service.enable(KEY)
  expect(enabled.state).toBe('enabled')
  await service.flushPersistence()
  return service
}

describe('A06-fix — staged successor is a pending candidate, not the activation candidate', () => {
  it('keeps the installed release as the record manifest and marks the update available', async () => {
    const store = new InMemoryExtensionRecordStore()
    await installEnabled(store)

    const service = await open(store, P1)
    const record = recordOf(service)
    expect(record.manifest.version).toBe('0.1.0')
    expect(record.installedVersion).toBe('0.1.0')
    expect(record.state).toBe('enabled')
    expect(record.updatedVersion).toBe('0.2.0')
    expect(record.candidateDigest).toBe(extensionManifestDigest(P1))
    expect(record.approvedDigest).toBe(extensionManifestDigest(P))
    expect(service.candidateManifest(KEY)?.version).toBe('0.2.0')
    expect(service.pendingCandidate(KEY)?.manifest.version).toBe('0.2.0')
  })

  it('disable → enable with an unreviewed successor staged never bricks (B07 §2.6)', async () => {
    const store = new InMemoryExtensionRecordStore()
    await installEnabled(store)

    const service = await open(store, P1)
    const disabled = await service.disable(KEY)
    expect(disabled.state).toBe('disabled')
    const enabled = await service.enable(KEY)
    expect(enabled.state).toBe('enabled')
    expect(enabled.diagnostics).toEqual([])
    expect(enabled.manifest.version).toBe('0.1.0')
    await service.flushPersistence()

    // And after a rebuild the truth is the same.
    const reopened = await open(store, P1)
    expect(recordOf(reopened).state).toBe('enabled')
  })

  it('re-staging the installed pair withdraws the successor (B07 §2.7 recovery)', async () => {
    const store = new InMemoryExtensionRecordStore()
    await installEnabled(store)

    const staged = await open(store, P1)
    staged.reviewPermissions(KEY, ['content.read'], 'operator-1')
    await staged.flushPersistence()
    expect(recordOf(staged).candidateReview?.digest).toBe(extensionManifestDigest(P1))

    const recovered = await open(store, P)
    const record = recordOf(recovered)
    expect(recovered.pendingCandidate(KEY)).toBeNull()
    expect(record.updatedVersion).toBeNull()
    expect(record.candidateDigest).toBe(extensionManifestDigest(P))
    expect(record.candidateReview).toBeNull()
    const enabled = await recovered.enable(KEY)
    expect(enabled.state).toBe('enabled')
  })
})

describe('A06-fix — the candidate review and the upgrade gate', () => {
  it('binds a review recorded while a successor is staged to the successor only', async () => {
    const store = new InMemoryExtensionRecordStore()
    await installEnabled(store)

    const service = await open(store, P1)
    const reviewed = service.reviewPermissions(KEY, ['content.read'], 'operator-2')
    expect(reviewed.candidateReview?.digest).toBe(extensionManifestDigest(P1))
    expect(reviewed.candidateReview?.permissionsReviewed).toEqual(['content.read'])
    expect(reviewed.candidateReview?.reviewedBy).toBe('operator-2')
    // The installed release's binding — and its derived state — is untouched.
    expect(reviewed.approvedDigest).toBe(extensionManifestDigest(P))
    expect(reviewed.permissionsReviewed).toEqual(['content.read'])
    expect(reviewed.state).toBe('enabled')
    await service.flushPersistence()

    const reopened = await open(store, P1)
    expect(recordOf(reopened).candidateReview?.digest).toBe(extensionManifestDigest(P1))
    expect(recordOf(reopened).state).toBe('enabled')
  })

  it('refuses the upgrade before the candidate review, with the review gate’s own error', async () => {
    const store = new InMemoryExtensionRecordStore()
    await installEnabled(store)

    const service = await open(store, P1)
    let activations = 0
    const refused = await service.upgradeStagedCandidate(KEY, async () => {
      activations += 1
      return { release: '0.2.0', digest: 'sha256:archive' }
    })
    expect(activations).toBe(0)
    expect(refused.installedVersion).toBe('0.1.0')
    expect(refused.diagnostics.join(' ')).toContain('permission not reviewed: content.read')
  })

  it('refuses when the candidate review approves only part of the candidate’s permissions', async () => {
    const store = new InMemoryExtensionRecordStore()
    await installEnabled(store)

    const service = await open(store, P1)
    service.reviewPermissions(KEY, [], 'operator-1')
    const refused = await service.upgradeStagedCandidate(KEY, async () => ({
      release: '0.2.0',
      digest: 'sha256:archive',
    }))
    expect(refused.installedVersion).toBe('0.1.0')
    expect(refused.diagnostics.join(' ')).toContain('permission not reviewed: content.read')
  })

  it('a failed activation leaves the record and the running release untouched', async () => {
    const store = new InMemoryExtensionRecordStore()
    await installEnabled(store)

    const service = await open(store, P1)
    service.reviewPermissions(KEY, ['content.read'], 'operator-1')
    const failed = await service.upgradeStagedCandidate(KEY, async () => {
      throw new Error('candidate worker failed its handshake')
    })
    expect(failed.installedVersion).toBe('0.1.0')
    expect(failed.manifest.version).toBe('0.1.0')
    expect(failed.diagnostics.join(' ')).toContain('upgrade failed')
    expect(failed.diagnostics.join(' ')).toContain('handshake')
    // The candidate review survives the failure: fixing the candidate
    // does not force a second review.
    expect(failed.candidateReview?.digest).toBe(extensionManifestDigest(P1))
  })

  it('promotes the candidate after its recorded review and stashes the outgoing release', async () => {
    const store = new InMemoryExtensionRecordStore()
    await installEnabled(store)

    const service = await open(store, P1)
    service.reviewPermissions(KEY, ['content.read'], 'operator-1')
    const upgraded = await service.upgradeStagedCandidate(KEY, async () => ({
      release: '0.2.0',
      digest: 'sha256:archive',
    }))
    expect(upgraded.state).toBe('enabled')
    expect(upgraded.installedVersion).toBe('0.2.0')
    expect(upgraded.manifest.version).toBe('0.2.0')
    expect(upgraded.approvedDigest).toBe(extensionManifestDigest(P1))
    expect(upgraded.candidateDigest).toBe(extensionManifestDigest(P1))
    expect(upgraded.permissionsReviewed).toEqual(['content.read'])
    expect(upgraded.grantedPermissions).toEqual(['content.read'])
    expect(upgraded.candidateReview).toBeNull()
    expect(upgraded.updatedVersion).toBeNull()
    expect(upgraded.previousRelease?.manifest.version).toBe('0.1.0')
    expect(upgraded.previousRelease?.approvedDigest).toBe(extensionManifestDigest(P))
    await service.flushPersistence()

    const reopened = await open(store, P1)
    const record = recordOf(reopened)
    expect(record.installedVersion).toBe('0.2.0')
    expect(record.state).toBe('enabled')
    expect(reopened.pendingCandidate(KEY)).toBeNull()
  })
})

describe('A06-fix — rollback restores the stashed release on the record', () => {
  it('swaps manifest and review binding back, and a second rollback returns', async () => {
    const store = new InMemoryExtensionRecordStore()
    await installEnabled(store)

    const service = await open(store, P1)
    service.reviewPermissions(KEY, ['content.read'], 'operator-1')
    await service.upgradeStagedCandidate(KEY, async () => ({
      release: '0.2.0',
      digest: 'sha256:archive',
    }))
    await service.flushPersistence()

    const rolled = await service.notePackageRollback(KEY, '0.1.0')
    expect(rolled.installedVersion).toBe('0.1.0')
    expect(rolled.manifest.version).toBe('0.1.0')
    expect(rolled.approvedDigest).toBe(extensionManifestDigest(P))
    expect(rolled.permissionsReviewed).toEqual(['content.read'])
    expect(rolled.grantedPermissions).toEqual(['content.read'])
    expect(rolled.state).toBe('enabled')
    expect(rolled.previousRelease?.manifest.version).toBe('0.2.0')
    await service.flushPersistence()

    const reopened = await open(store, P)
    expect(recordOf(reopened).installedVersion).toBe('0.1.0')
    expect(recordOf(reopened).state).toBe('enabled')

    const forward = await reopened.notePackageRollback(KEY, '0.2.0')
    expect(forward.installedVersion).toBe('0.2.0')
    expect(forward.manifest.version).toBe('0.2.0')
    expect(forward.approvedDigest).toBe(extensionManifestDigest(P1))
  })

  it('keeps the A06 behaviour for a record with no stash: version follows, nothing else claimed', async () => {
    const store = new InMemoryExtensionRecordStore()
    const service = await open(store, P1)
    service.install(KEY)
    const rolled = await service.notePackageRollback(KEY, '0.1.0')
    expect(rolled.installedVersion).toBe('0.1.0')
    expect(rolled.manifest.version).toBe('0.2.0')
    expect(rolled.diagnostics.join(' ')).toContain('rolled back')
  })
})
