import { describe, expect, it } from 'vitest'

import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import {
  blockedAction,
  checkUninstallRequest,
  connectorCenterItem,
  extensionCenterItem,
  grantDiffFor,
  moduleCenterItem,
  themeCenterItem,
  validateExtensionConfig,
} from '../../src/modules/extensions/extension-center'
import {
  ExtensionLifecycleService,
  InMemoryExtensionRecordStore,
  extensionManifestDigest,
  type ExtensionRecord,
} from '../../src/modules/extensions/lifecycle'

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
  configSchema: { version: 1, jsonSchema: { type: 'object', additionalProperties: false } },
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

const CENTER_MANIFEST = manifest('example.center', {
  permissions: ['connections.manage', 'content.read'],
})
const CENTER_DIGEST = extensionManifestDigest(CENTER_MANIFEST)

const record = (overrides: Partial<ExtensionRecord> = {}): ExtensionRecord => ({
  manifest: CENTER_MANIFEST,
  source: 'local-deployment',
  state: 'installed',
  diagnostics: [],
  permissionsReviewed: [],
  grantedPermissions: [],
  candidateDigest: CENTER_DIGEST,
  approvedDigest: null,
  candidateReview: null,
  previousRelease: null,
  reviewedBy: null,
  reviewedAt: null,
  generation: 1,
  appliedMigrationVersions: [],
  installedVersion: '1.0.0',
  restartRequired: false,
  health: null,
  installedAt: '2026-12-26T00:00:00.000Z',
  updatedVersion: null,
  config: {},
  lastExportAt: null,
  ...overrides,
})

const POLICY = ['connections.manage', 'content.read']
const CATALOGUE = ['connections.manage', 'content.read', 'data.export', 'data.delete']

describe('A06 grant diff — requested vs policy vs review vs granted', () => {
  it('reports a granted permission as granted', () => {
    const diff = grantDiffFor(
      record({
        permissionsReviewed: ['connections.manage'],
        grantedPermissions: ['connections.manage'],
        approvedDigest: CENTER_DIGEST,
      }),
      { deploymentPolicy: POLICY, catalogue: CATALOGUE },
    )
    expect(diff.entries.find((entry) => entry.permission === 'connections.manage')?.state).toBe(
      'granted',
    )
    expect(diff.entries.find((entry) => entry.permission === 'content.read')?.state).toBe(
      'not-reviewed',
    )
    expect(diff.digestBound).toBe(true)
    expect(diff.allGranted).toBe(false)
  })

  it('reports a permission outside deployment policy as outside-policy even when reviewed', () => {
    const diff = grantDiffFor(
      record({ permissionsReviewed: ['connections.manage', 'content.read'] }),
      { deploymentPolicy: ['connections.manage'], catalogue: CATALOGUE },
    )
    expect(diff.entries.find((entry) => entry.permission === 'content.read')?.state).toBe(
      'outside-policy',
    )
  })

  it('reports a permission outside the frozen catalogue as outside-catalogue', () => {
    const custom = record({
      manifest: manifest('example.center', { permissions: ['made.up'] }),
      permissionsReviewed: ['made.up'],
    })
    const diff = grantDiffFor(custom, {
      deploymentPolicy: ['made.up'],
      catalogue: CATALOGUE,
    })
    expect(diff.entries[0]?.state).toBe('outside-catalogue')
  })

  it('reports reviewed-but-not-granted when the review no longer binds to the manifest digest', () => {
    const diff = grantDiffFor(
      record({
        permissionsReviewed: ['connections.manage', 'content.read'],
        grantedPermissions: [],
        approvedDigest: 'sha256:stale',
        candidateDigest: CENTER_DIGEST,
      }),
      { deploymentPolicy: POLICY, catalogue: CATALOGUE },
    )
    expect(diff.digestBound).toBe(false)
    expect(diff.entries.find((entry) => entry.permission === 'connections.manage')?.state).toBe(
      'reviewed-not-granted',
    )
  })
})

describe('A06 configure — config validated against the manifest config schema', () => {
  const schema = {
    version: 1,
    jsonSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['mode'],
      properties: {
        mode: { type: 'string', enum: ['quiet', 'loud'] },
        retries: { type: 'integer' },
        flags: { type: 'array', items: { type: 'string' } },
      },
    },
  }

  it('accepts a conforming config', () => {
    expect(validateExtensionConfig(schema, { mode: 'quiet', retries: 2, flags: ['a'] })).toEqual([])
  })

  it('rejects a non-object config', () => {
    expect(validateExtensionConfig(schema, 'nope').length).toBeGreaterThan(0)
    expect(validateExtensionConfig(schema, [1, 2]).length).toBeGreaterThan(0)
  })

  it('rejects unknown keys when additionalProperties is false', () => {
    const issues = validateExtensionConfig(schema, { mode: 'quiet', bogus: true })
    expect(issues.join(' ')).toContain('bogus')
  })

  it('rejects a missing required key and an out-of-enum value', () => {
    expect(validateExtensionConfig(schema, { retries: 1 }).join(' ')).toContain('mode')
    expect(validateExtensionConfig(schema, { mode: 'deafening' }).join(' ')).toContain('mode')
  })

  it('rejects wrong scalar types, including a non-integer number for integer', () => {
    expect(validateExtensionConfig(schema, { mode: 'quiet', retries: 'two' }).length).toBe(1)
    expect(validateExtensionConfig(schema, { mode: 'quiet', retries: 1.5 }).length).toBe(1)
  })

  it('an open object schema accepts arbitrary keys', () => {
    expect(
      validateExtensionConfig({ version: 1, jsonSchema: { type: 'object' } }, { anything: 1 }),
    ).toEqual([])
  })
})

describe('A06 uninstall choices — retain, archive, export, separately confirmed delete', () => {
  it('retain is the default for a retain-policy extension', () => {
    expect(checkUninstallRequest('retain', {})).toEqual({ ok: true, mode: 'retain' })
    expect(checkUninstallRequest('retain', { mode: 'retain' })).toEqual({
      ok: true,
      mode: 'retain',
    })
  })

  it('archive is the default for an archive-policy extension', () => {
    expect(checkUninstallRequest('archive', {})).toEqual({ ok: true, mode: 'archive' })
  })

  it('delete is never the default: a delete-confirmed policy requires choosing delete explicitly', () => {
    const check = checkUninstallRequest('delete-confirmed', {})
    expect(check.ok).toBe(false)
    if (!check.ok) {
      expect(check.reason).toContain('delete')
      expect(check.recovery.length).toBeGreaterThan(0)
    }
  })

  it('delete requires the separate confirmation flag even after choosing delete', () => {
    const check = checkUninstallRequest('delete-confirmed', { mode: 'delete' })
    expect(check.ok).toBe(false)
    if (!check.ok) expect(check.reason).toContain('confirm')
    expect(
      checkUninstallRequest('delete-confirmed', { mode: 'delete', confirmDelete: true }),
    ).toEqual({ ok: true, mode: 'delete' })
  })

  it('an export-policy uninstall is blocked until an export has completed', () => {
    const blocked = checkUninstallRequest('export', {})
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) expect(blocked.reason).toContain('export')
    expect(checkUninstallRequest('export', { exported: true })).toEqual({
      ok: true,
      mode: 'export',
    })
  })

  it('a mode that contradicts the manifest policy is refused with a reason and recovery', () => {
    const check = checkUninstallRequest('retain', { mode: 'delete', confirmDelete: true })
    expect(check.ok).toBe(false)
    if (!check.ok) {
      expect(check.reason).toContain('retain')
      expect(check.recovery).toContain('retain')
    }
  })
})

describe('A06 center item views — real fields, nothing hard-coded', () => {
  it('extension item carries source, versions, grant diff, budget, health and audit', () => {
    const item = extensionCenterItem({
      record: record({
        state: 'enabled',
        health: { status: 'healthy' },
        permissionsReviewed: ['connections.manage'],
        grantedPermissions: ['connections.manage'],
        approvedDigest: CENTER_DIGEST,
        config: { mode: 'quiet' },
      }),
      capabilities: ['grammar.local.check'],
      deploymentPolicy: POLICY,
      catalogue: CATALOGUE,
      audit: [
        {
          id: 'a1',
          action: 'extension.installed',
          outcome: 'allowed',
          occurredAt: '2026-12-26T01:00:00.000Z',
        },
      ],
    })
    expect(item.kind).toBe('extension')
    expect(item.source).toBe('local-deployment')
    expect(item.currentVersion).toBe('1.0.0')
    expect(item.candidateVersion).toBe('1.0.0')
    expect(item.state).toBe('enabled')
    expect(item.health?.status).toBe('healthy')
    expect(item.budget.concurrency).toBe(1)
    expect(item.grantDiff.allGranted).toBe(false)
    expect(item.config).toEqual({ mode: 'quiet' })
    expect(item.audit).toHaveLength(1)
    expect(item.uninstallPolicy).toBe('retain')
  })

  it('package item exposes rollback availability from the runtime pointers', () => {
    const item = extensionCenterItem({
      record: record({ source: 'trusted-package' }),
      capabilities: [],
      deploymentPolicy: POLICY,
      catalogue: CATALOGUE,
      packagePointer: { release: '0.2.0', digest: 'sha256:aaa', activatedAt: 't' },
      packagePrevious: { release: '0.1.0', digest: 'sha256:bbb', activatedAt: 't' },
    })
    expect(item.canRollback).toBe(true)
    expect(item.packagePointer?.release).toBe('0.2.0')
    const noPrevious = extensionCenterItem({
      record: record({ source: 'trusted-package' }),
      capabilities: [],
      deploymentPolicy: POLICY,
      catalogue: CATALOGUE,
      packagePointer: { release: '0.2.0', digest: 'sha256:aaa', activatedAt: 't' },
      packagePrevious: null,
    })
    expect(noPrevious.canRollback).toBe(false)
  })

  it('module item maps requested/registered drift from the adapter report', () => {
    const item = moduleCenterItem({
      id: 'newsletter',
      title: 'Newsletter',
      requestedState: 'enabled',
      registeredState: 'unregistered',
      effectiveState: 'drift',
      dependencies: ['crm'],
      dependencyClosure: ['crm', 'forms'],
      missingDependencies: [],
      prunedFields: [],
      collections: 15,
      globals: 0,
      tasks: 4,
    })
    expect(item.kind).toBe('module')
    expect(item.drift).toBe(true)
    expect(item.effectiveState).toBe('drift')
    expect(item.counts).toEqual({ collections: 15, globals: 0, tasks: 4 })
  })

  it('theme item surfaces incompatibility and discovery errors truthfully', () => {
    const broken = themeCenterItem({
      key: 'theme-packages/broken',
      label: 'broken',
      source: 'theme-package',
      compatible: false,
      error: 'Asset integrity mismatch. Reinstall the package.',
    })
    expect(broken.kind).toBe('theme')
    expect(broken.compatible).toBe(false)
    expect(broken.error).toContain('integrity')
    const builtin = themeCenterItem({
      key: 'neutral-starter',
      label: 'neutral-starter',
      source: 'bundled-renderer',
      version: '1.0.0',
      compatible: true,
    })
    expect(builtin.version).toBe('1.0.0')
  })

  it('connector item reports vault presence as a boolean and never the reference itself', () => {
    const item = connectorCenterItem('merchant-connections', {
      id: 'm1',
      site: 'site-1',
      providerKey: 'stripe',
      label: 'Stripe',
      status: 'active',
      credentialReference: 'vault://secret-reference-value',
    })
    expect(item.kind).toBe('connector')
    expect(item.hasVaultReference).toBe(true)
    expect(JSON.stringify(item)).not.toContain('vault://secret-reference-value')
    const bare = connectorCenterItem('merchant-connections', {
      id: 'm2',
      providerKey: 'stripe',
      status: 'disabled',
    })
    expect(bare.hasVaultReference).toBe(false)
    expect(bare.state).toBe('disabled')
  })

  it('blockedAction carries error, reason and recovery', () => {
    expect(blockedAction('Nope.', 'Because reasons.', 'Do this instead.')).toEqual({
      error: 'Nope.',
      reason: 'Because reasons.',
      recovery: 'Do this instead.',
    })
  })
})

describe('A06 lifecycle additions — configure, export mark, package rollback note', () => {
  const makeService = (store?: InMemoryExtensionRecordStore) =>
    new ExtensionLifecycleService(
      {
        coreVersion: '0.1.0',
        schemaVersion: '1.0.0',
        grantedPermissions: [],
        now: () => '2026-12-26T02:00:00.000Z',
      },
      store,
    )

  it('configure persists across a restart and disable deletes nothing', async () => {
    const store = new InMemoryExtensionRecordStore()
    const first = makeService(store)
    first.discover({
      manifest: manifest('example.center'),
      source: 'local-deployment',
      trusted: true,
    })
    first.install('example.center')
    first.configure('example.center', { mode: 'quiet' })
    await first.disable('example.center')
    await first.flushPersistence()

    const second = makeService(store)
    second.discover({
      manifest: manifest('example.center'),
      source: 'local-deployment',
      trusted: true,
    })
    await second.hydrate()
    const after = second.records().find((entry) => entry.manifest.key === 'example.center')
    expect(after?.state).toBe('disabled')
    // Disable removed the registration from the enabled set, not the data:
    // the record and its configuration survive intact.
    expect(after?.config).toEqual({ mode: 'quiet' })
    expect(after?.installedVersion).toBe('1.0.0')
  })

  it('markExported stamps lastExportAt on the record', async () => {
    const service = makeService()
    service.discover({
      manifest: manifest('example.center'),
      source: 'local-deployment',
      trusted: true,
    })
    service.install('example.center')
    const exported = service.markExported('example.center')
    expect(exported.lastExportAt).toBe('2026-12-26T02:00:00.000Z')
  })

  it('notePackageRollback moves the installed version back and records why', async () => {
    const service = makeService()
    service.discover({
      manifest: manifest('example.center', { version: '0.2.0' }),
      source: 'trusted-package',
      trusted: true,
    })
    service.install('example.center')
    const rolled = await service.notePackageRollback('example.center', '0.1.0')
    expect(rolled.installedVersion).toBe('0.1.0')
    expect(rolled.diagnostics.join(' ')).toContain('rolled back')
  })
})
