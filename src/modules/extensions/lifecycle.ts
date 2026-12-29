import { createHash } from 'node:crypto'

import { gt, valid } from 'semver'

import type { Capability, Iso8601Instant } from '../core/contracts'
import { redact } from '../core/logging'
import type { AgentToolRuntime, RegisteredTool } from './agent-runtime'
import { canonicalJsonV1, deriveEffectiveStateV1 } from './contract-v1'
import type { EventMessageV1 } from './contract-v1'
import type { ExtensionManifest, ResourceBudget } from './contracts'
import { validateEnable, validateExtensionManifest } from './registry'

/**
 * Immutable digest of a manifest's canonical form. A recorded permission
 * review binds to this digest (the record's `approvedDigest`): if the
 * package bytes change after review, the approval no longer covers the
 * manifest and activation fails until a fresh review is recorded (A02).
 */
export function extensionManifestDigest(manifest: ExtensionManifest): string {
  return `sha256:${createHash('sha256').update(canonicalJsonV1(manifest)).digest('hex')}`
}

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
/**
 * A recorded review of a STAGED successor release (A06-fix, B07 F-07).
 * The installed release keeps its own review binding (`approvedDigest` /
 * `permissionsReviewed`); a successor that has merely been staged gets
 * its own binding here, so reviewing it can never disturb the release
 * that is actually running, and the upgrade gate can demand a review
 * bound to the candidate's exact digest before anything activates it.
 */
export type ExtensionCandidateReview = {
  /** Manifest digest of the staged candidate this review approved. */
  digest: string
  permissionsReviewed: readonly string[]
  reviewedBy: string | null
  reviewedAt: Iso8601Instant | null
}
/**
 * The release an upgrade replaced, kept on the record (A06-fix) the way
 * the package runtime keeps its previous pointer: manifest plus the
 * review binding that was in force for it, so a rollback restores the
 * record to the same truth the pointer flip restores on disk.
 */
export type ExtensionPreviousRelease = {
  manifest: ExtensionManifest
  permissionsReviewed: readonly string[]
  approvedDigest: string | null
}
export type ExtensionSource = 'local-deployment' | 'trusted-package'
export type ExtensionHealth = { status: 'healthy' | 'degraded' | 'failed'; detail?: string }
export type ExtensionLifecycleHooks = {
  onEnable?: () => Promise<void>
  onDisable?: () => Promise<void>
  health?: () => Promise<ExtensionHealth>
  migrate?: (ownership: ExtensionManifest['migrations']) => Promise<void>
  onUninstall?: (policy: ExtensionManifest['uninstall']) => Promise<void>
  /**
   * Committed-fact delivery for package workers (A04): the supervised
   * process boundary calls this after recording the event in its inbox;
   * the host acknowledges delivery only once the hook resolves
   * (ack-after-commit, protocol v1 §6). The in-process lifecycle service
   * never calls it — durable outbox delivery is A08/A09 territory.
   */
  onEvent?: (event: EventMessageV1) => Promise<void>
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
  /**
   * Stored intent: the operator-facing lifecycle position as last committed.
   * This is NOT the effective state — reads derive the effective state from
   * stored intent plus current validity, compatibility, grant satisfaction
   * and health via the frozen A01 derivation (`deriveEffectiveStateV1`).
   */
  state: ExtensionLifecycleState
  diagnostics: readonly string[]
  permissionsReviewed: readonly string[]
  grantedPermissions: readonly string[]
  /** Digest of the manifest currently discovered as the activation candidate. */
  candidateDigest: string | null
  /** Digest of the manifest whose permissions a recorded review approved. */
  approvedDigest: string | null
  /** Recorded review of the staged successor candidate, when one was reviewed (A06-fix). */
  candidateReview: ExtensionCandidateReview | null
  /** The release the last upgrade replaced, for rollback reconciliation (A06-fix). */
  previousRelease: ExtensionPreviousRelease | null
  /** Who recorded the latest permission review (operator id), when known. */
  reviewedBy: string | null
  reviewedAt: Iso8601Instant | null
  /**
   * Monotonic commit generation, incremented on every persisted write.
   * Activation captures it before running effects and refuses to commit
   * over a newer generation (generation fencing, A02).
   */
  generation: number
  appliedMigrationVersions: readonly string[]
  installedVersion: string | null
  restartRequired: boolean
  health: ExtensionHealth | null
  installedAt: Iso8601Instant | null
  updatedVersion: string | null
  /**
   * Operator configuration for this extension, validated by the caller
   * against the manifest's configSchema before it is stored (A06). It is
   * extension-owned data: disable never touches it, and it survives
   * restarts with the record.
   */
  config: Record<string, unknown>
  /** When the extension's data was last exported through the operator plane (A06); gates export-policy uninstalls. */
  lastExportAt: Iso8601Instant | null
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
  /**
   * Optional cross-process per-key lock used to serialize activation. The
   * Payload store implements it with a PostgreSQL advisory lock; when a
   * store offers none, the service falls back to a process-wide serializer.
   */
  withKeyLock?: <T>(key: string, run: () => Promise<T>) => Promise<T>
  /**
   * Non-null when the store's backing storage is unavailable (e.g. the
   * extension-records collection is not registered at floor). The
   * lifecycle fails closed while this is set: hydration loads nothing and
   * mutations are not persisted (A00 §8.4).
   */
  unavailableReason?: () => string | null
}

/** Per-key serializer for activation (enable / upgrade). */
export type ExtensionActivationLock = {
  withLock<T>(key: string, run: () => Promise<T>): Promise<T>
}

const sharedLockChains = new Map<string, Promise<unknown>>()
/**
 * Process-wide fallback activation lock: serializes activations for a key
 * across every service instance in this process. Cross-process safety is
 * the store lock's job (PostgreSQL advisory lock) plus generation fencing.
 */
export const inProcessExtensionLock: ExtensionActivationLock = {
  withLock(key, run) {
    const previous = sharedLockChains.get(key) ?? Promise.resolve()
    const current = previous.then(run, run)
    sharedLockChains.set(
      key,
      current.then(
        () => undefined,
        () => undefined,
      ),
    )
    return current
  },
}

/** Thrown inside an upgrade when generation fencing refuses a checkpoint. */
class GenerationFenceError extends Error {
  constructor(readonly current: ExtensionRecord) {
    super('extension record generation changed during activation')
  }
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
  /**
   * Deployment grant policy: the permissions this deployment may grant at
   * all. This is an operator-side policy list — it is never derived from
   * what manifests request (requests are not grants, A01 contract §3).
   */
  grantedPermissions: readonly string[]
  /**
   * When set, the frozen grant catalogue: a requested permission outside
   * it can never be granted, however policy or review are configured.
   * The production discovery factory always sets it (A02).
   */
  grantCatalogue?: readonly string[]
  now?: () => Iso8601Instant
}
export type UninstallResult = { removed: boolean; requiredAction: ExtensionManifest['uninstall'] }

/** Server-only coordinator: discovery accepts deployed metadata; it never downloads or dynamically loads code. */
export class ExtensionLifecycleService {
  private readonly discovered = new Map<string, DiscoveredExtension>()
  /**
   * Staged successor candidates (A06-fix, B07 F-07): a discovered
   * manifest whose digest differs from an INSTALLED record's manifest
   * is not the activation candidate — the installed release stays the
   * candidate every activation path judges — it is a pending candidate
   * that only the upgrade action may promote. Before this split, the
   * newest discovery silently replaced the candidate, so enable judged
   * the staged successor against the installed release's review and
   * refused (the disable→enable brick), while the upgrade action,
   * resolving the record's own manifest, upgraded a record to itself.
   */
  private readonly pendingCandidates = new Map<string, DiscoveredExtension>()
  private readonly state = new Map<string, ExtensionRecord>()
  private persistence: Promise<void> = Promise.resolve()
  private readonly upgradesInProgress = new Set<string>()
  /** Set when the record store could not be read at hydrate time. */
  private hydrateError: string | null = null
  constructor(
    private readonly environment: ExtensionLifecycleEnvironment,
    private readonly store?: ExtensionRecordStore,
    private readonly options?: { lock?: ExtensionActivationLock },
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

  /**
   * Loads persisted records over freshly discovered candidates (restart
   * survival), then revalidates each one: a persisted record is stored
   * intent, not truth, so its effective state is re-derived against the
   * current environment before anything may act on it (A00 §8.5, A02).
   * An unreadable store fails closed — hydration completes with the
   * discovery state and nothing can report enabled from records nobody
   * could read (A00 §8.4).
   */
  async hydrate(): Promise<readonly ExtensionRecord[]> {
    if (!this.store) return this.records()
    let persisted: readonly ExtensionRecord[]
    try {
      persisted = await this.store.loadAll()
    } catch (error) {
      this.hydrateError = safeError(error)
      return this.records()
    }
    for (const raw of persisted) {
      if (!this.discovered.has(raw.manifest.key)) continue
      const adopted = this.adoptLegacyReview(raw)
      // A06-fix: reconcile the freshly discovered candidate against the
      // persisted record before deriving — a staged successor becomes
      // the pending candidate, never the activation candidate.
      const split = this.splitCandidate(
        raw.manifest.key,
        this.discovered.get(raw.manifest.key)!,
        adopted,
      )
      const derived = this.deriveRecord(split)
      const demoted =
        (split.state === 'enabled' || split.state === 'degraded') && derived.state !== split.state
      if (demoted) {
        // Persist the correction so the store converges to the truth.
        this.save(derived)
      } else if (split !== raw) {
        this.save(split)
      } else {
        this.state.set(raw.manifest.key, raw)
      }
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
    // Re-discovery must not wipe a persisted lifecycle for the same key.
    // A06-fix: for an installed record the discovered entry is split —
    // the installed release stays the activation candidate and a
    // differing discovery becomes the pending (upgrade) candidate.
    if (existing && existing.installedVersion) {
      const kept = this.splitCandidate(candidate.manifest.key, candidate, existing)
      this.state.set(candidate.manifest.key, kept)
      return kept
    }
    const record: ExtensionRecord = {
      manifest: candidate.manifest,
      source: candidate.source,
      state: diagnostics.length ? 'incompatible' : 'compatible',
      diagnostics,
      permissionsReviewed: [],
      // Requests are not grants: a freshly discovered record holds no
      // granted permissions until policy, catalogue and a recorded review
      // intersect at activation time (A02).
      grantedPermissions: [],
      candidateDigest: extensionManifestDigest(candidate.manifest),
      approvedDigest: null,
      candidateReview: null,
      previousRelease: null,
      reviewedBy: null,
      reviewedAt: null,
      generation: 0,
      appliedMigrationVersions: [],
      installedVersion: null,
      restartRequired: Boolean(candidate.restartRequired),
      health: null,
      installedAt: null,
      updatedVersion: null,
      config: {},
      lastExportAt: null,
    }
    this.discovered.set(candidate.manifest.key, candidate)
    this.pendingCandidates.delete(candidate.manifest.key)
    this.state.set(candidate.manifest.key, record)
    return record
  }
  /**
   * The staged successor awaiting an upgrade decision for a key, or
   * null when the staged pair IS the installed release (or nothing is
   * staged). This is the only candidate the review and upgrade actions
   * may bind to an installed record (A06-fix).
   */
  pendingCandidate(key: string): DiscoveredExtension | null {
    return this.pendingCandidates.get(key) ?? null
  }
  /** The pending candidate's manifest, for views that show what an upgrade would install. */
  candidateManifest(key: string): ExtensionManifest | null {
    return this.pendingCandidates.get(key)?.manifest ?? null
  }
  /**
   * Splits a discovered entry against an installed record (A06-fix):
   * an entry whose digest equals the record's manifest IS the installed
   * release and becomes the activation candidate; a differing entry is
   * a staged successor — it becomes the pending candidate, the record
   * notes it as an available update, and the activation candidate is
   * re-anchored to the installed manifest (the entry's hooks are kept:
   * for packages they are the runtime's version-agnostic closures).
   * Returns the record unchanged (same object) when nothing moved, so
   * hydration does not churn generations on every read.
   */
  private splitCandidate(
    key: string,
    entry: DiscoveredExtension,
    record: ExtensionRecord,
  ): ExtensionRecord {
    if (!record.installedVersion) return record
    const entryDigest = extensionManifestDigest(entry.manifest)
    if (entryDigest === extensionManifestDigest(record.manifest)) {
      this.discovered.set(key, entry)
      this.pendingCandidates.delete(key)
      // The staged pair is the installed release again: a candidate
      // review bound to some withdrawn successor's digest is spent.
      const staleReview =
        record.candidateReview !== null && record.candidateReview.digest !== entryDigest
      if (record.candidateDigest === entryDigest && record.updatedVersion === null && !staleReview)
        return record
      return {
        ...record,
        candidateDigest: entryDigest,
        updatedVersion: null,
        ...(staleReview ? { candidateReview: null } : {}),
      }
    }
    this.pendingCandidates.set(key, entry)
    this.discovered.set(key, { ...entry, manifest: record.manifest })
    if (record.candidateDigest === entryDigest && record.updatedVersion === entry.manifest.version)
      return record
    return {
      ...record,
      candidateDigest: entryDigest,
      updatedVersion: entry.manifest.version,
    }
  }
  /**
   * The explicit recorded review that replaces automatic approval (A02):
   * the reviewer approves a subset of the requested permissions; the
   * review is persisted, stamped with reviewer and time, and bound to the
   * digest of the exact manifest reviewed. Approvals outside the frozen
   * catalogue (when enforced) are not recordable as grants.
   */
  reviewPermissions(key: string, approved: readonly string[], reviewer?: string): ExtensionRecord {
    const record = this.require(key)
    // A06-fix (B07 F-07): while a successor is staged, the operator's
    // review is OF THE SUCCESSOR — it is the only manifest a review can
    // usefully bind, and binding it to the installed release instead
    // was the mechanism that made staged upgrades unreachable. The
    // candidate review is stored separately (candidateReview) so the
    // installed release's own binding — and its derived state — is
    // untouched until the upgrade action actually promotes it.
    const pending = this.pendingCandidates.get(key)
    if (pending && record.installedVersion) {
      const requested = pending.manifest.permissions
      let reviewed = [...new Set(approved.filter((permission) => requested.includes(permission)))]
      if (this.environment.grantCatalogue)
        reviewed = reviewed.filter((permission) =>
          this.environment.grantCatalogue!.includes(permission),
        )
      return this.save({
        ...record,
        candidateReview: {
          digest: extensionManifestDigest(pending.manifest),
          permissionsReviewed: reviewed,
          reviewedBy: reviewer ?? record.reviewedBy,
          reviewedAt: this.now(),
        },
      })
    }
    const requested = record.manifest.permissions
    let reviewed = [...new Set(approved.filter((permission) => requested.includes(permission)))]
    if (this.environment.grantCatalogue)
      reviewed = reviewed.filter((permission) =>
        this.environment.grantCatalogue!.includes(permission),
      )
    const denied = requested
      .filter((permission) => !reviewed.includes(permission))
      .map((permission) => `permission denied: ${permission}`)
    const next: ExtensionRecord = {
      ...record,
      permissionsReviewed: reviewed,
      approvedDigest: extensionManifestDigest(record.manifest),
      reviewedBy: reviewer ?? record.reviewedBy,
      reviewedAt: this.now(),
      diagnostics: [
        ...record.diagnostics.filter((item) => !item.startsWith('permission denied:')),
        ...denied,
      ],
    }
    return this.save({ ...next, grantedPermissions: this.effectiveGrants(next) })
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
      grantedPermissions: this.effectiveGrants(record),
    })
  }
  /** Activation is serialized per key (store advisory lock where offered, process-wide lock otherwise) and fenced by record generation. */
  async enable(key: string): Promise<ExtensionRecord> {
    return this.withActivationLock(key, async () => {
      const result = await this.enableLocked(key)
      // The commit must be durable before the lock is released: save() is
      // queued, and a racing worker that refreshes from the store before
      // the write lands would act on the pre-activation record. A failed
      // flush stays on the persistence chain for flushPersistence()
      // callers to surface; it does not change the activation result.
      await this.flushPersistence().catch(() => undefined)
      return result
    })
  }
  private async enableLocked(key: string): Promise<ExtensionRecord> {
    // Worker pickup: revalidate against the newest committed record first.
    await this.refreshFromStore(key)
    const candidate = this.candidate(key),
      record = this.require(key)
    // Already enabled: a racing worker's duplicate activation is a no-op,
    // not a failure — one active writer already committed it. The derived
    // view is returned so a record demoted since then reports its truth.
    if (record.state === 'enabled') return this.deriveRecord(record)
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
    const generationAtStart = record.generation
    try {
      await candidate.hooks?.migrate?.(candidate.manifest.migrations)
      await candidate.hooks?.onEnable?.()
      const superseded = await this.fenceCheck(key, generationAtStart)
      if (superseded) {
        // Another writer committed while our effects ran: discard this
        // activation instead of overwriting the winning record.
        this.unregisterTools(candidate)
        const current = this.deriveRecord(superseded)
        return {
          ...current,
          diagnostics: [
            ...current.diagnostics,
            `activation superseded: extension record generation changed during activation (expected ${generationAtStart}, found ${superseded.generation}); this activation was discarded.`,
          ],
        }
      }
      this.registerTools(candidate)
      return this.save({
        ...record,
        state: 'enabled',
        diagnostics: [],
        health: { status: 'healthy' },
        grantedPermissions: this.effectiveGrants(record),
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
    await this.refreshFromStore(key)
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
    await this.refreshFromStore(key)
    const candidate = this.candidate(key)
    let record = this.require(key)
    // Revalidate before probing: a health probe observes an extension, it
    // never rehabilitates one. If revalidation demoted the record out of
    // the enabled family, the probe does not run and cannot re-enable it.
    const derived = this.deriveRecord(record)
    if (derived.state !== record.state) {
      if (derived.state !== 'enabled' && derived.state !== 'degraded') {
        this.unregisterTools(candidate)
        return this.save(derived)
      }
      record = this.save(derived)
    }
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
   * Stores operator configuration for an extension (A06). The caller is
   * responsible for validating the value against the manifest's
   * configSchema first; the service persists it verbatim on the record.
   * Configuration is data, not state: it survives disable and restart.
   */
  configure(key: string, config: Record<string, unknown>): ExtensionRecord {
    const record = this.require(key)
    return this.save({ ...record, config: { ...config } })
  }
  /** Records that an export of this extension's data completed (A06); an export-policy uninstall requires this stamp. */
  markExported(key: string): ExtensionRecord {
    const record = this.require(key)
    return this.save({ ...record, lastExportAt: this.now() })
  }
  /**
   * Reconciles the record after the package runtime rolled a trusted
   * package back to a previous release (A04 pointers, driven from the
   * Extension Center in A06). The runtime has already relaunched the
   * previous bytes; the record's installed version follows it, under
   * the activation lock so the note cannot interleave with an upgrade.
   */
  async notePackageRollback(key: string, release: string): Promise<ExtensionRecord> {
    return this.withActivationLock(key, async () => {
      await this.refreshFromStore(key)
      const record = this.require(key)
      // A06-fix: when the upgrade that produced the runtime's previous
      // pointer also stashed the replaced release on the record, the
      // rollback restores that release's manifest and review binding —
      // the record must describe the bytes the pointer flip just made
      // live, not the release that was rolled back from. The outgoing
      // release takes the stash's place, mirroring the pointer swap, so
      // a second rollback returns to it. Records without a stash (an
      // upgrade predating this reconciliation) keep the A06 behaviour:
      // the installed version follows the pointer and nothing else is
      // claimed about the manifest.
      const previous = record.previousRelease
      const restored =
        previous && previous.manifest.version === release
          ? {
              manifest: previous.manifest,
              permissionsReviewed: previous.permissionsReviewed,
              approvedDigest: previous.approvedDigest,
              candidateDigest: extensionManifestDigest(previous.manifest),
              previousRelease: {
                manifest: record.manifest,
                permissionsReviewed: record.permissionsReviewed,
                approvedDigest: record.approvedDigest,
              } as ExtensionPreviousRelease,
            }
          : {}
      const swapped: ExtensionRecord = {
        ...record,
        ...restored,
        installedVersion: release,
        updatedVersion: null,
        // The release now live was reviewed when it was promoted; a
        // staged candidate review bound to some other digest no longer
        // describes anything actionable.
        candidateReview: null,
      }
      const next = this.save({
        ...swapped,
        grantedPermissions: this.effectiveGrants(swapped),
        diagnostics: [
          ...record.diagnostics,
          `rolled back to release ${release} (operator rollback); the previous reviewed bytes are running again.`,
        ],
      })
      await this.flushPersistence().catch(() => undefined)
      return next
    })
  }
  /**
   * Promotes the staged successor candidate to the installed release
   * (A06-fix, B07 F-07). The gate is the recorded-review gate itself,
   * run against the CANDIDATE: compatibility and dependency validation
   * for the candidate manifest, the deployment-policy / frozen-catalogue
   * ceiling, and a recorded review bound to the candidate's exact
   * digest covering every permission it requests — the same
   * `permission not reviewed` diagnostics activation produces. Only a
   * passing gate invokes `activate` (the caller's pointer-flipping
   * activation, e.g. the package runtime's stageAndActivate); a failed
   * activation leaves the record — and, by the runtime's
   * candidate-first contract, the running release — untouched. On
   * success the record swaps to the candidate manifest, the candidate
   * review becomes the installed review, and the outgoing release is
   * stashed as `previousRelease` for rollback.
   */
  async upgradeStagedCandidate(
    key: string,
    activate: () => Promise<{ release: string; digest: string }>,
  ): Promise<ExtensionRecord> {
    const record = this.require(key)
    if (this.upgradesInProgress.has(key))
      return { ...record, diagnostics: ['extension upgrade is already running.'] }
    return this.withActivationLock(key, async () => {
      this.upgradesInProgress.add(key)
      try {
        await this.refreshFromStore(key)
        const current = this.require(key)
        const pending = this.pendingCandidates.get(key)
        if (!pending)
          return {
            ...current,
            diagnostics: ['no staged candidate to upgrade to: stage the successor release first.'],
          }
        const candidateManifest = pending.manifest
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
          ...this.candidatePermissionIssues(current, candidateManifest),
        ]
        if (issues.length) return { ...current, diagnostics: issues }
        let pointer: { release: string; digest: string }
        try {
          pointer = await activate()
        } catch (error) {
          return {
            ...current,
            diagnostics: [`upgrade failed: ${safeError(error)}`],
          }
        }
        if (pointer.release !== candidateManifest.version)
          return {
            ...current,
            diagnostics: [
              `upgrade failed: activation produced release ${pointer.release}, not the staged candidate ${candidateManifest.version}; the record was not changed.`,
            ],
          }
        const candidateDigest = extensionManifestDigest(candidateManifest)
        const swapped: ExtensionRecord = {
          ...current,
          manifest: candidateManifest,
          candidateDigest,
          approvedDigest: candidateDigest,
          permissionsReviewed: current.candidateReview?.permissionsReviewed ?? [],
          candidateReview: null,
          previousRelease: {
            manifest: current.manifest,
            permissionsReviewed: current.permissionsReviewed,
            approvedDigest: current.approvedDigest,
          },
          installedVersion: candidateManifest.version,
          updatedVersion: null,
          appliedMigrationVersions: [
            ...new Set([
              ...current.appliedMigrationVersions,
              ...candidateManifest.migrations.versions,
            ]),
          ],
          diagnostics: [],
        }
        this.discovered.set(key, pending)
        this.pendingCandidates.delete(key)
        const saved = this.save({
          ...swapped,
          grantedPermissions: this.effectiveGrants(swapped),
        })
        // Durable before lock release, as in enable() (see there).
        await this.flushPersistence().catch(() => undefined)
        return saved
      } finally {
        this.upgradesInProgress.delete(key)
      }
    })
  }
  /**
   * The review gate for a staged candidate (A06-fix): the candidate's
   * permissions against the deployment-policy ceiling, the frozen
   * catalogue, and the candidate review — which must be bound to the
   * candidate's exact digest and cover every permission it requests.
   * The diagnostics are the derivation's own strings, so a refusal
   * reads exactly like the activation refusal it replaces.
   */
  private candidatePermissionIssues(
    record: ExtensionRecord,
    candidateManifest: ExtensionManifest,
  ): string[] {
    const review = record.candidateReview
    const bound = review !== null && review.digest === extensionManifestDigest(candidateManifest)
    return [
      ...candidateManifest.permissions
        .filter(
          (permission) =>
            !this.environment.grantedPermissions.includes(permission) ||
            (this.environment.grantCatalogue &&
              !this.environment.grantCatalogue.includes(permission)),
        )
        .map((permission) => `permission denied: ${permission}`),
      ...candidateManifest.permissions
        .filter((permission) => !bound || !review!.permissionsReviewed.includes(permission))
        .map((permission) => `permission not reviewed: ${permission}`),
    ]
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
    // Serialized with enable() per key; migration checkpoints are fenced
    // by record generation inside runUpgrade (A02).
    return this.withActivationLock(key, async () => {
      this.upgradesInProgress.add(key)
      try {
        await this.refreshFromStore(key)
        const result = await this.runUpgrade(key, candidateManifest, hooks, this.require(key))
        // Durable before lock release, as in enable() (see there).
        await this.flushPersistence().catch(() => undefined)
        return result
      } finally {
        this.upgradesInProgress.delete(key)
      }
    })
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
        .filter(
          (permission) =>
            !this.environment.grantedPermissions.includes(permission) ||
            (this.environment.grantCatalogue &&
              !this.environment.grantCatalogue.includes(permission)),
        )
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
    let lastOwnGeneration = record.generation
    const saveCompleted = async (versions: readonly string[]) => {
      // Generation fencing: never checkpoint over a record another writer
      // committed while our migration effects were running. The effects
      // themselves are replay-safe (idempotent runners), so refusing the
      // checkpoint loses nothing — a later upgrade resumes and re-runs.
      const superseded = await this.fenceCheck(key, lastOwnGeneration)
      if (superseded) throw new GenerationFenceError(superseded)
      checkpoint = this.save({
        ...checkpoint,
        appliedMigrationVersions: [...checkpoint.appliedMigrationVersions, ...versions],
      })
      lastOwnGeneration = checkpoint.generation
      await this.flushPersistence()
    }
    const supersededResult = (current: ExtensionRecord): ExtensionRecord => {
      const fresh = this.deriveRecord(current)
      return {
        ...fresh,
        diagnostics: [
          ...fresh.diagnostics,
          `upgrade superseded: extension record generation changed during migration (expected ${lastOwnGeneration}, found ${current.generation}); migration effects are replay-safe and resume from the committed record.`,
        ],
      }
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
      if (error instanceof GenerationFenceError) return supersededResult(error.current)
      return { ...checkpoint, diagnostics: [`upgrade failed: ${safeError(error)}`] }
    }
    const superseded = await this.fenceCheck(key, lastOwnGeneration)
    if (superseded) return supersededResult(superseded)
    const candidate = this.candidate(key)
    this.discovered.set(key, {
      ...candidate,
      manifest: candidateManifest,
      hooks: { ...candidate.hooks, ...hooks },
    })
    const swapped: ExtensionRecord = {
      ...checkpoint,
      manifest: candidateManifest,
      candidateDigest: extensionManifestDigest(candidateManifest),
      // The upgrade re-validated the candidate against the recorded review
      // above, so the approval now binds to the candidate's digest.
      approvedDigest: extensionManifestDigest(candidateManifest),
      // A06-fix bookkeeping, kept truthful on this path too: the
      // outgoing release is stashed for rollback reconciliation, and a
      // candidate review bound to any other digest is spent.
      candidateReview:
        checkpoint.candidateReview &&
        checkpoint.candidateReview.digest === extensionManifestDigest(candidateManifest)
          ? checkpoint.candidateReview
          : null,
      previousRelease: {
        manifest: record.manifest,
        permissionsReviewed: record.permissionsReviewed,
        approvedDigest: record.approvedDigest,
      },
      installedVersion: candidateManifest.version,
      updatedVersion: null,
      state: record.state === 'update-available' ? 'enabled' : record.state,
      diagnostics: [],
    }
    this.pendingCandidates.delete(key)
    return this.save({
      ...swapped,
      grantedPermissions: this.effectiveGrants(swapped),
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
    this.pendingCandidates.delete(key)
    if (this.store && !this.storeUnavailableReason()) {
      this.persistence = this.persistence.then(() => this.store!.remove(key))
      await this.flushPersistence()
    }
    return { removed: true, requiredAction: policy }
  }
  records(): readonly ExtensionRecord[] {
    // Every read path sees the derived effective state, never raw stored
    // intent (A01 contract §5, A02).
    return [...this.state.values()].map((record) => this.deriveRecord(record))
  }
  budget(key: string): ResourceBudget {
    return this.require(key).manifest.budget
  }
  capabilities(key: string): readonly Capability[] {
    const record = this.deriveRecord(this.require(key))
    // Fail closed: only an effectively-enabled extension exposes capabilities.
    if (record.state !== 'enabled') return []
    return record.manifest.provides.map((key) => ({
      key,
      support: 'supported',
      observedAt: this.now(),
    }))
  }
  /** A requested permission is granted only at the intersection of deployment policy, the frozen catalogue (when enforced) and a recorded review. */
  private grantAllowed(permission: string, record: ExtensionRecord): boolean {
    return (
      this.environment.grantedPermissions.includes(permission) &&
      record.permissionsReviewed.includes(permission) &&
      (!this.environment.grantCatalogue || this.environment.grantCatalogue.includes(permission))
    )
  }
  private effectiveGrants(record: ExtensionRecord): readonly string[] {
    return record.manifest.permissions.filter((permission) => this.grantAllowed(permission, record))
  }
  /** True when every requested permission is granted AND the recorded review still covers the exact manifest bytes. */
  private permissionsSatisfied(record: ExtensionRecord): boolean {
    if (!record.manifest.permissions.every((permission) => this.grantAllowed(permission, record)))
      return false
    if (record.manifest.permissions.length === 0) return true
    return (
      record.approvedDigest !== null &&
      record.approvedDigest === extensionManifestDigest(record.manifest)
    )
  }
  private permissionIssues(record: ExtensionRecord): string[] {
    const digestMismatch =
      record.manifest.permissions.length > 0 &&
      record.approvedDigest !== null &&
      record.approvedDigest !== extensionManifestDigest(record.manifest)
    return [
      ...record.manifest.permissions
        .filter(
          (permission) =>
            !this.environment.grantedPermissions.includes(permission) ||
            (this.environment.grantCatalogue &&
              !this.environment.grantCatalogue.includes(permission)),
        )
        .map((permission) => `permission denied: ${permission}`),
      ...record.manifest.permissions
        .filter((permission) => !record.permissionsReviewed.includes(permission) || digestMismatch)
        .map((permission) => `permission not reviewed: ${permission}`),
    ]
  }
  /**
   * The frozen A01 derivation, wired in: effective state is recomputed
   * from (stored intent, current manifest validity, current compatibility,
   * current grant satisfaction, last health). Never-installed records are
   * already validated fresh at discover time and pass through unchanged.
   * When the derived state differs, diagnostics are recomputed from the
   * current truth — never wiped (A00 §8.5).
   */
  private deriveRecord(record: ExtensionRecord): ExtensionRecord {
    if (
      record.installedVersion === null &&
      (record.state === 'discovered' ||
        record.state === 'compatible' ||
        record.state === 'incompatible')
    )
      return record
    const manifestIssues = validateExtensionManifest(record.manifest)
    const compatIssues = this.compatibility(record.manifest)
    const permissionIssues = this.permissionIssues(record)
    const derived = deriveEffectiveStateV1({
      storedState: record.state,
      manifestValid: manifestIssues.length === 0,
      compatible: compatIssues.length === 0,
      permissionsSatisfied: this.permissionsSatisfied(record),
      health: record.health?.status ?? null,
    })
    if (derived.state === record.state) return record
    return {
      ...record,
      state: derived.state,
      diagnostics: [
        ...new Set([
          ...manifestIssues,
          ...compatIssues,
          ...permissionIssues,
          ...derived.diagnostics,
        ]),
      ],
    }
  }
  /**
   * Records persisted before A02 carry a recorded review
   * (`permissionsReviewed`) but no digest binding. Under the scoped policy
   * for existing trusted entries, a review that already covers every
   * requested permission is adopted and bound to the manifest it was
   * recorded against; anything less stays unbound and fails activation
   * until a fresh review is recorded.
   */
  private adoptLegacyReview(record: ExtensionRecord): ExtensionRecord {
    if (record.approvedDigest !== null) return record
    const covers = record.manifest.permissions.every((permission) =>
      record.permissionsReviewed.includes(permission),
    )
    if (!covers) return record
    return {
      ...record,
      approvedDigest: extensionManifestDigest(record.manifest),
      reviewedBy:
        record.reviewedBy ??
        (record.manifest.permissions.length > 0 ? 'legacy-recorded-review' : null),
    }
  }
  private storeUnavailableReason(): string | null {
    return this.store?.unavailableReason?.() ?? this.hydrateError
  }
  private withActivationLock<T>(key: string, run: () => Promise<T>): Promise<T> {
    if (this.options?.lock) return this.options.lock.withLock(key, run)
    if (this.store?.withKeyLock) return this.store.withKeyLock(key, run)
    return inProcessExtensionLock.withLock(key, run)
  }
  /**
   * Generation fencing: after flushing this service's own queued writes,
   * a stored generation different from the one captured at activation
   * start means another writer committed first — the stale activation
   * must not commit over it. Returns the winning record, or null.
   */
  private async fenceCheck(
    key: string,
    expectedGeneration: number,
  ): Promise<ExtensionRecord | null> {
    if (!this.store) return null
    await this.flushPersistence()
    const fresh = (await this.store.loadAll()).find((record) => record.manifest.key === key)
    if (!fresh || fresh.generation === expectedGeneration) return null
    return fresh
  }
  /**
   * Worker pickup / reconnect: adopt a newer committed record from the
   * store before acting on a possibly stale in-memory copy.
   */
  private async refreshFromStore(key: string): Promise<void> {
    if (!this.store) return
    try {
      const fresh = (await this.store.loadAll()).find((record) => record.manifest.key === key)
      const current = this.state.get(key)
      if (fresh && current && fresh.generation > current.generation) {
        // A06-fix: a record adopted from the store is reconciled
        // against this service's discovered candidate the same way
        // hydration reconciles it — another writer's upgrade must not
        // leave this service judging a stale candidate split.
        const entry = this.discovered.get(key)
        this.state.set(key, entry ? this.splitCandidate(key, entry, fresh) : fresh)
      }
    } catch {
      // Store unreadable: keep the in-memory copy; persistence fails
      // closed at save time instead of throwing here.
    }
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
    const current = this.state.get(manifest.key)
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
      // Policy ceiling, frozen catalogue, recorded review and its digest
      // binding — the same checks the effective-state derivation applies.
      ...(current
        ? this.permissionIssues({ ...current, manifest })
        : manifest.permissions.map((permission) => `permission not reviewed: ${permission}`)),
      ...(enabledDependencies
        ? manifest.dependencies
            .filter((key) => {
              const dependency = this.state.get(key)
              return !dependency || this.deriveRecord(dependency).state !== 'enabled'
            })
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
    // Every committed write advances the record generation (fencing).
    let next: ExtensionRecord = { ...record, generation: record.generation + 1 }
    const unavailable = this.storeUnavailableReason()
    if (
      unavailable &&
      !next.diagnostics.some((item) => item.startsWith('extension record store unavailable:'))
    ) {
      // Fail closed while the store is unavailable: keep the in-memory
      // state, skip persistence, and say so on the record itself.
      next = {
        ...next,
        diagnostics: [
          ...next.diagnostics,
          `extension record store unavailable: ${unavailable}; change was not persisted.`,
        ],
      }
    }
    this.state.set(next.manifest.key, next)
    if (this.store && !unavailable) {
      const store = this.store
      const committed = next
      this.persistence = this.persistence.then(() => store.put(committed))
    }
    return next
  }
  private now() {
    return (this.environment.now ?? (() => new Date().toISOString()))()
  }
}
const safeError = (error: unknown) => redact(String(error)) as string
