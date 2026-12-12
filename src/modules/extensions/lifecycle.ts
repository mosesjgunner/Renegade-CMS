import { gt, valid } from 'semver'

import type { Capability, Iso8601Instant } from '../core/contracts'
import { redact } from '../core/logging'
import type { AgentToolRuntime, RegisteredTool } from './agent-runtime'
import type { ExtensionManifest, ResourceBudget } from './contracts'
import { validateEnable, validateExtensionManifest } from './registry'

const isNewerVersion = (version: string, current: string) => {
  if (version === current) return false
  return valid(version) && valid(current) ? gt(version, current) : true
}

export type ExtensionLifecycleState =
  | 'discovered'
  | 'compatible'
  | 'incompatible'
  | 'installed'
  | 'disabled'
  | 'enabled'
  | 'degraded'
  | 'update-available'
  | 'failed'
export type ExtensionSource = 'local-deployment' | 'trusted-package'
export type ExtensionHealth = { status: 'healthy' | 'degraded' | 'failed'; detail?: string }
export type ExtensionLifecycleHooks = {
  onEnable?: () => Promise<void>
  onDisable?: () => Promise<void>
  health?: () => Promise<ExtensionHealth>
  migrate?: (ownership: ExtensionManifest['migrations']) => Promise<void>
  onUninstall?: (policy: ExtensionManifest['uninstall']) => Promise<void>
}
export type DiscoveredExtension = {
  manifest: ExtensionManifest
  source: ExtensionSource
  trusted: boolean
  restartRequired?: boolean
  hooks?: ExtensionLifecycleHooks
  /** Agent tools this extension contributes while enabled. */
  tools?: readonly RegisteredTool[]
}
export type ExtensionRecord = {
  manifest: ExtensionManifest
  source: ExtensionSource
  state: ExtensionLifecycleState
  diagnostics: readonly string[]
  permissionsReviewed: readonly string[]
  grantedPermissions: readonly string[]
  appliedMigrationVersions: readonly string[]
  installedVersion: string | null
  restartRequired: boolean
  health: ExtensionHealth | null
  installedAt: Iso8601Instant | null
  updatedVersion: string | null
}
/**
 * Durable seam behind the lifecycle service. The in-memory default keeps the
 * historical unit-test behaviour; production wires a Payload-backed store so
 * install/enable state survives a restart.
 */
export type ExtensionRecordStore = {
  loadAll(): Promise<readonly ExtensionRecord[]>
  put(record: ExtensionRecord): Promise<void>
  remove(key: string): Promise<void>
}
export class InMemoryExtensionRecordStore implements ExtensionRecordStore {
  private readonly records = new Map<string, ExtensionRecord>()
  async loadAll() {
    return [...this.records.values()]
  }
  async put(record: ExtensionRecord) {
    this.records.set(record.manifest.key, record)
  }
  async remove(key: string) {
    this.records.delete(key)
  }
}
export type ExtensionMigrationRunner = {
  version: string
  // Required with durable lifecycle storage. The runner must use the operation
  // ID to make its own committed effect safe to retry after a lost acknowledgement.
  replay?: 'idempotent'
  up: (operationId: string) => Promise<void>
}
export type ExtensionUpgradeHooks = ExtensionLifecycleHooks & {
  migrations?: readonly ExtensionMigrationRunner[]
}
export type ExtensionLifecycleEnvironment = {
  coreVersion: string
  schemaVersion: string
  grantedPermissions: readonly string[]
  now?: () => Iso8601Instant
}
export type UninstallResult = { removed: boolean; requiredAction: ExtensionManifest['uninstall'] }

/** Server-only coordinator: discovery accepts deployed metadata; it never downloads or dynamically loads code. */
export class ExtensionLifecycleService {
  private readonly discovered = new Map<string, DiscoveredExtension>()
  private readonly state = new Map<string, ExtensionRecord>()
  private persistence: Promise<void> = Promise.resolve()
  private readonly upgradesInProgress = new Set<string>()
  constructor(
    private readonly environment: ExtensionLifecycleEnvironment,
    private readonly store?: ExtensionRecordStore,
  ) {}

  private toolRuntime?: AgentToolRuntime

  /**
   * Attach the agent tool runtime that enabled extensions publish their
   * tools into. Optional: without one, tool registration is a no-op and
   * lifecycle behaviour is unchanged.
   */
  attachToolRuntime(runtime: AgentToolRuntime | undefined): void {
    this.toolRuntime = runtime
  }

  private registerTools(candidate: DiscoveredExtension) {
    if (!this.toolRuntime) return
    for (const tool of candidate.tools ?? []) this.toolRuntime.registerTool(tool)
  }
  private unregisterTools(candidate: DiscoveredExtension) {
    if (!this.toolRuntime) return
    for (const tool of candidate.tools ?? []) this.toolRuntime.unregisterTool(tool.manifest.name)
  }

  /** Loads persisted records over freshly discovered candidates (restart survival). */
  async hydrate(): Promise<readonly ExtensionRecord[]> {
    if (!this.store) return this.records()
    for (const persisted of await this.store.loadAll()) {
      if (this.discovered.has(persisted.manifest.key))
        this.state.set(persisted.manifest.key, persisted)
    }
    return this.records()
  }
  /** Awaits every queued store write; rejects with the first store failure. */
  async flushPersistence(): Promise<void> {
    await this.persistence
  }

  discover(candidate: DiscoveredExtension): ExtensionRecord {
    const diagnostics = [
      ...validateExtensionManifest(candidate.manifest),
      ...this.compatibility(candidate.manifest),
    ]
    const existing = this.state.get(candidate.manifest.key)
    const record: ExtensionRecord = {
      manifest: candidate.manifest,
      source: candidate.source,
      state: diagnostics.length ? 'incompatible' : 'compatible',
      diagnostics,
      permissionsReviewed: [],
      grantedPermissions: this.environment.grantedPermissions,
      appliedMigrationVersions: [],
      installedVersion: null,
      restartRequired: Boolean(candidate.restartRequired),
      health: null,
      installedAt: null,
      updatedVersion: null,
    }
    this.discovered.set(candidate.manifest.key, candidate)
    // Re-discovery must not wipe a persisted lifecycle for the same key.
    if (existing && existing.installedVersion) {
      this.state.set(candidate.manifest.key, existing)
      return existing
    }
    this.state.set(candidate.manifest.key, record)
    return record
  }
  reviewPermissions(key: string, approved: readonly string[]): ExtensionRecord {
    const record = this.require(key),
      requested = record.manifest.permissions
    const reviewed = [...new Set(approved.filter((permission) => requested.includes(permission)))]
    const denied = requested
      .filter((permission) => !reviewed.includes(permission))
      .map((permission) => `permission denied: ${permission}`)
    return this.save({
      ...record,
      permissionsReviewed: reviewed,
      diagnostics: [
        ...record.diagnostics.filter((item) => !item.startsWith('permission denied:')),
        ...denied,
      ],
    })
  }
  install(key: string): ExtensionRecord {
    const candidate = this.candidate(key),
      record = this.require(key),
      issues = this.activationIssues(candidate.manifest, false)
    if (!candidate.trusted)
      return this.save({
        ...record,
        state: 'incompatible',
        diagnostics: [
          ...issues,
          'installation refused: executable extensions must be explicitly trusted server deployments.',
        ],
      })
    if (issues.length) return this.save({ ...record, state: 'incompatible', diagnostics: issues })
    return this.save({
      ...record,
      state: 'installed',
      diagnostics: [],
      installedAt: this.now(),
      installedVersion: record.manifest.version,
      grantedPermissions: this.environment.grantedPermissions,
    })
  }
  async enable(key: string): Promise<ExtensionRecord> {
    const candidate = this.candidate(key),
      record = this.require(key)
    if (!['installed', 'disabled', 'degraded', 'update-available'].includes(record.state))
      return this.save({
        ...record,
        state: 'failed',
        diagnostics: ['extension must be installed before activation.'],
      })
    const issues = this.activationIssues(candidate.manifest, true)
    if (issues.length) {
      this.unregisterTools(candidate)
      return this.save({ ...record, state: 'disabled', diagnostics: issues })
    }
    try {
      await candidate.hooks?.migrate?.(candidate.manifest.migrations)
      await candidate.hooks?.onEnable?.()
      this.registerTools(candidate)
      return this.save({
        ...record,
        state: 'enabled',
        diagnostics: [],
        health: { status: 'healthy' },
        appliedMigrationVersions: [
          ...new Set([
            ...record.appliedMigrationVersions,
            ...candidate.manifest.migrations.versions,
          ]),
        ],
      })
    } catch (error) {
      return this.save({
        ...record,
        state: 'failed',
        diagnostics: [`activation failed: ${safeError(error)}`],
        health: { status: 'failed' },
      })
    }
  }
  async disable(key: string): Promise<ExtensionRecord> {
    const candidate = this.candidate(key),
      record = this.require(key)
    this.unregisterTools(candidate)
    try {
      await candidate.hooks?.onDisable?.()
      return this.save({ ...record, state: 'disabled', health: null })
    } catch (error) {
      return this.save({
        ...record,
        state: 'degraded',
        diagnostics: [`disable failed: ${safeError(error)}`],
        health: { status: 'degraded' },
      })
    }
  }
  async checkHealth(key: string): Promise<ExtensionRecord> {
    const candidate = this.candidate(key),
      record = this.require(key)
    if (!['enabled', 'degraded'].includes(record.state)) return record
    try {
      const health = (await candidate.hooks?.health?.()) ?? { status: 'healthy' as const }
      return this.save({
        ...record,
        state: health.status === 'healthy' ? 'enabled' : 'degraded',
        health,
        diagnostics: health.detail ? [health.detail] : [],
      })
    } catch (error) {
      const detail = safeError(error)
      return this.save({
        ...record,
        state: 'degraded',
        health: { status: 'degraded', detail },
        diagnostics: [`health check failed: ${detail}`],
      })
    }
  }
  markUpdateAvailable(key: string, version: string): ExtensionRecord {
    const record = this.require(key)
    return this.save({ ...record, state: 'update-available', updatedVersion: version })
  }
  /**
   * Upgrades an installed extension to a candidate manifest. Validation uses
   * the same validateEnable path as activation; only migrations newer than
   * the installed version run, in manifest order. Any failure leaves the old
   * version and state active while retaining durable checkpoints for successful
   * steps. An idempotent runner owns recovery of its effect if a process stops
   * before the lifecycle checkpoint. Success then swaps the installed version.
   */
  async upgrade(
    key: string,
    candidateManifest: ExtensionManifest,
    hooks: ExtensionUpgradeHooks = {},
  ): Promise<ExtensionRecord> {
    const record = this.require(key)
    if (this.upgradesInProgress.has(key))
      return { ...record, diagnostics: ['extension upgrade is already running.'] }
    this.upgradesInProgress.add(key)
    try {
      return await this.runUpgrade(key, candidateManifest, hooks, record)
    } finally {
      this.upgradesInProgress.delete(key)
    }
  }
  private async runUpgrade(
    key: string,
    candidateManifest: ExtensionManifest,
    hooks: ExtensionUpgradeHooks,
    record: ExtensionRecord,
  ): Promise<ExtensionRecord> {
    if (candidateManifest.key !== key)
      return { ...record, diagnostics: ['upgrade manifest belongs to a different extension.'] }
    if (!record.installedVersion)
      return { ...record, diagnostics: ['extension must be installed before upgrade.'] }
    const installed = this.records()
      .filter(
        (item) =>
          item.manifest.key !== key &&
          !['discovered', 'compatible', 'incompatible'].includes(item.state),
      )
      .map((item) => item.manifest)
    const issues = [
      ...validateEnable(
        candidateManifest,
        installed,
        this.environment.coreVersion,
        this.environment.schemaVersion,
      ),
      ...candidateManifest.permissions
        .filter((permission) => !this.environment.grantedPermissions.includes(permission))
        .map((permission) => `permission denied: ${permission}`),
      ...candidateManifest.permissions
        .filter((permission) => !record.permissionsReviewed.includes(permission))
        .map((permission) => `permission not reviewed: ${permission}`),
    ]
    if (issues.length) return { ...record, diagnostics: issues }
    const pending = candidateManifest.migrations.versions.filter(
      (version) =>
        !record.appliedMigrationVersions.includes(version) &&
        isNewerVersion(version, record.installedVersion!),
    )
    const runners = pending.map((version) =>
      hooks.migrations?.find((migration) => migration.version === version),
    )
    const hasLegacyBatch =
      pending.length > 0 && runners.every((runner) => runner === undefined) && !!hooks.migrate
    if (this.store && runners.some((runner) => runner?.replay !== 'idempotent'))
      return {
        ...record,
        diagnostics: ['persisted upgrade requires a replay-safe runner for each migration.'],
      }
    if (!hasLegacyBatch && runners.some((runner) => runner === undefined))
      return { ...record, diagnostics: ['upgrade has a migration without a registered runner.'] }

    let checkpoint = record
    const saveCompleted = async (versions: readonly string[]) => {
      checkpoint = this.save({
        ...checkpoint,
        appliedMigrationVersions: [...checkpoint.appliedMigrationVersions, ...versions],
      })
      await this.flushPersistence()
    }
    try {
      // Finish prior persistence before starting a new effect.
      await this.flushPersistence()
      if (hasLegacyBatch) {
        // Compatibility path for the non-persisted test/runtime adapter only.
        await hooks.migrate!({ ...candidateManifest.migrations, versions: pending })
        await saveCompleted(pending)
      } else {
        for (const runner of runners) {
          if (!runner) throw new Error('missing upgrade runner')
          await runner.up(JSON.stringify([key, runner.version]))
          // A later step must not run until this completed step is durable.
          await saveCompleted([runner.version])
        }
      }
    } catch (error) {
      return { ...checkpoint, diagnostics: [`upgrade failed: ${safeError(error)}`] }
    }
    const candidate = this.candidate(key)
    this.discovered.set(key, {
      ...candidate,
      manifest: candidateManifest,
      hooks: { ...candidate.hooks, ...hooks },
    })
    return this.save({
      ...checkpoint,
      manifest: candidateManifest,
      installedVersion: candidateManifest.version,
      updatedVersion: null,
      state: record.state === 'update-available' ? 'enabled' : record.state,
      diagnostics: [],
    })
  }
  async uninstall(
    key: string,
    options: { confirmDelete?: boolean; exported?: boolean } = {},
  ): Promise<UninstallResult> {
    const candidate = this.candidate(key),
      record = this.require(key),
      policy = record.manifest.uninstall
    if (record.state === 'enabled') await this.disable(key)
    if (policy === 'delete-confirmed' && !options.confirmDelete)
      throw new Error('Uninstall requires explicit delete confirmation.')
    if (policy === 'export' && !options.exported)
      throw new Error('Uninstall requires a completed export.')
    await candidate.hooks?.onUninstall?.(policy)
    this.state.delete(key)
    this.discovered.delete(key)
    if (this.store) {
      this.persistence = this.persistence.then(() => this.store!.remove(key))
      await this.flushPersistence()
    }
    return { removed: true, requiredAction: policy }
  }
  records(): readonly ExtensionRecord[] {
    return [...this.state.values()]
  }
  budget(key: string): ResourceBudget {
    return this.require(key).manifest.budget
  }
  capabilities(key: string): readonly Capability[] {
    const record = this.require(key)
    // Fail closed: only an enabled extension exposes capabilities.
    if (record.state !== 'enabled') return []
    return record.manifest.provides.map((key) => ({
      key,
      support: 'supported',
      observedAt: this.now(),
    }))
  }
  private compatibility(manifest: ExtensionManifest) {
    return validateEnable(
      manifest,
      [],
      this.environment.coreVersion,
      this.environment.schemaVersion,
    ).filter((issue) => !issue.startsWith('missing dependency:'))
  }
  private activationIssues(manifest: ExtensionManifest, enabledDependencies: boolean) {
    const reviewed = this.state.get(manifest.key)?.permissionsReviewed ?? []
    const installed = this.records()
      .filter(
        (record) =>
          record.manifest.key !== manifest.key &&
          !['discovered', 'compatible', 'incompatible'].includes(record.state),
      )
      .map((record) => record.manifest)
    return [
      ...validateEnable(
        manifest,
        installed,
        this.environment.coreVersion,
        this.environment.schemaVersion,
      ),
      ...manifest.permissions
        .filter((permission) => !this.environment.grantedPermissions.includes(permission))
        .map((permission) => `permission denied: ${permission}`),
      ...manifest.permissions
        .filter((permission) => !reviewed.includes(permission))
        .map((permission) => `permission not reviewed: ${permission}`),
      ...(enabledDependencies
        ? manifest.dependencies
            .filter((key) => this.state.get(key)?.state !== 'enabled')
            .map((key) => `dependency not enabled: ${key}`)
        : []),
    ]
  }
  private require(key: string) {
    const record = this.state.get(key)
    if (!record) throw new Error(`Unknown extension: ${key}`)
    return record
  }
  private candidate(key: string) {
    const candidate = this.discovered.get(key)
    if (!candidate) throw new Error(`Unknown extension: ${key}`)
    return candidate
  }
  private save(record: ExtensionRecord) {
    this.state.set(record.manifest.key, record)
    if (this.store) {
      const store = this.store
      this.persistence = this.persistence.then(() => store.put(record))
    }
    return record
  }
  private now() {
    return (this.environment.now ?? (() => new Date().toISOString()))()
  }
}
const safeError = (error: unknown) => redact(String(error)) as string
