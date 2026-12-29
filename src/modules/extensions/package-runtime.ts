import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import type { ExtensionArchive } from '../../../packages/extension-sdk/src/archive'
import { inspectExtensionArchive } from '../../../packages/extension-sdk/src/kit'
import { redact } from '../core/logging'
import {
  canonicalJsonV1,
  validateExtensionDescriptorV1,
  type ExtensionDescriptorV1,
  type EventMessageV1,
  type InvokeMessageV1,
  type InvokeResponseV1,
} from './contract-v1'
import type { DiscoveredExtension, ExtensionLifecycleService } from './lifecycle'
import {
  PackageCircuitBreaker,
  PackageWorkerError,
  PackageWorkerSession,
  resolveWorkerPolicy,
  type PackageRecordsFrameHandler,
  type PackageWorkerPolicy,
  type ResolvedWorkerPolicy,
} from './package-host'

/**
 * EXTENSION-PRO A04 — deployment discovery and the package runtime.
 *
 * Approved deployment discovery runs alongside the existing static
 * entries: an operator stages A03 pairs (a `.repkg` archive plus its
 * digest-bound `descriptor.json`) outside the image; discovery here
 * verifies each pair before anything is trusted — descriptor valid
 * against the frozen v1 contract, publisher pinned by the deployment,
 * archive integrity and entry safety via the kit's inspection, the
 * descriptor's digest binding equal to the archive's digest, and the
 * descriptor's manifest canonically identical to the archive's. Only
 * then does a package become a lifecycle candidate, with its hooks
 * wired to the supervised process boundary in package-host.ts.
 *
 * Activation is pointer-based: each plugin's runtime directory holds
 * one materialized directory per digest and a `current.json` pointer
 * (written by tmp-file + rename, so the flip is atomic) plus the
 * previous pointer for rollback. A candidate worker must complete the
 * handshake before the pointer flips; a failed candidate leaves the
 * running version untouched.
 *
 * Nothing in this module runs at CMS startup: discovery is lazy (the
 * admin route's per-request service construction), failures are
 * diagnostics, and a broken staging area can never take the CMS down.
 */

/**
 * A08-fix (B06-rerun F-04): a per-plugin deployment binding. Endpoints
 * named here are bound by *deployment policy* — the operator's own
 * statement of where this package's infrastructure lives (its own
 * PostgreSQL schema is the canonical case). A bound endpoint is
 * deployment-granted egress: the worker may connect to exactly those
 * endpoints and nothing else. This is distinct from the
 * `network.egress` catalogue grant, which is the package *requesting*
 * reach to external providers and is governed by recorded review. A
 * package must not have to mislabel its own database as an external
 * provider — or request egress at all — to reach what the deployment
 * bound for it. Everything not bound in policy and not granted stays
 * denied: the default does not move.
 */
export type PackageDeploymentBinding = {
  /**
   * Bound endpoints, as `tcp://<host>:<port>` or `unix://<path>`.
   * A unix binding names a socket path or a directory (a PostgreSQL
   * unix endpoint is a directory holding `.s.PGSQL.<port>`).
   */
  endpoints?: readonly string[]
  /**
   * Environment the deployment supplies to this package's worker —
   * e.g. its database connection settings. Values come from the
   * deployment policy only, never from the host's own environment:
   * the constructed worker environment stays an allowlist, and a
   * binding is how an operator adds entries to it for one plugin.
   */
  env?: Readonly<Record<string, string>>
}

export type BoundEndpoint =
  | { kind: 'tcp'; host: string; port: number; raw: string }
  | { kind: 'unix'; path: string; raw: string }

/** Parses one bound-endpoint string; null when it is not a usable endpoint. */
export function parseBoundEndpoint(raw: string): BoundEndpoint | null {
  if (typeof raw !== 'string') return null
  const tcp = /^tcp:\/\/([^/:]+):(\d{1,5})$/.exec(raw.trim())
  if (tcp) {
    const port = Number(tcp[2])
    if (!Number.isInteger(port) || port < 1 || port > 65_535) return null
    return { kind: 'tcp', host: tcp[1].toLowerCase(), port, raw }
  }
  const unix = /^unix:\/\/(.+)$/.exec(raw.trim())
  if (unix) return { kind: 'unix', path: unix[1], raw }
  return null
}

export type ExtensionDeploymentPolicy = {
  /** Operator-owned staging area holding A03 pairs (read-only to the CMS). */
  stagingDir: string
  /** Host-writable runtime area: materialized packages, sockets, pointers. */
  runtimeDir: string
  /** Publisher keyIds this deployment pins out of band. */
  pinnedPublishers: readonly string[]
  /** Per-plugin deployment bindings (A08-fix): bound endpoints + supplied env. */
  bindings?: Readonly<Record<string, PackageDeploymentBinding>>
  worker?: PackageWorkerPolicy
}

export type StagedPackageDiagnostic = { plugin: string | null; message: string }

export type StagedPackage = {
  descriptor: ExtensionDescriptorV1
  archive: ExtensionArchive
  /** Directory holding the staged pair. */
  stagingPath: string
  archivePath: string
}

export type PackageDiscovery = {
  packages: StagedPackage[]
  diagnostics: StagedPackageDiagnostic[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Descriptor files in the staging area: the root itself, or one directory per package. */
const findDescriptorFiles = (stagingDir: string): string[] => {
  const found: string[] = []
  const rootDescriptor = join(stagingDir, 'descriptor.json')
  if (existsSync(rootDescriptor)) found.push(rootDescriptor)
  if (!existsSync(stagingDir)) return found
  for (const entry of readdirSync(stagingDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const candidate = join(stagingDir, entry.name, 'descriptor.json')
    if (existsSync(candidate)) found.push(candidate)
  }
  return found.sort()
}

const verifyStagedPair = (
  policy: ExtensionDeploymentPolicy,
  descriptorPath: string,
): { staged?: StagedPackage; diagnostic?: StagedPackageDiagnostic } => {
  const fail = (plugin: string | null, message: string) => ({
    diagnostic: { plugin, message },
  })
  let descriptor: ExtensionDescriptorV1
  try {
    descriptor = JSON.parse(readFileSync(descriptorPath, 'utf8')) as ExtensionDescriptorV1
  } catch {
    return fail(null, `descriptor is not valid JSON: ${descriptorPath}`)
  }
  if (!isRecord(descriptor) || typeof descriptor.plugin !== 'string')
    return fail(null, `descriptor has no plugin key: ${descriptorPath}`)
  const plugin = descriptor.plugin
  const validation = validateExtensionDescriptorV1(descriptor)
  if (!validation.ok)
    return fail(
      plugin,
      `descriptor rejected: ${validation.issues.map((entry) => `${entry.code} at ${entry.path}`).join('; ')}`,
    )
  if (!policy.pinnedPublishers.includes(descriptor.publisher.keyId))
    return fail(
      plugin,
      `publisher ${descriptor.publisher.keyId} is not pinned by this deployment; package refused`,
    )
  const dir = dirname(descriptorPath)
  const archives = readdirSync(dir).filter((name) => name.endsWith('.repkg'))
  if (archives.length === 0)
    return fail(plugin, `no .repkg archive staged beside the descriptor for ${plugin}`)
  let matched: { archive: ExtensionArchive; path: string } | null = null
  let lastIssues: string[] = []
  for (const name of archives) {
    const path = join(dir, name)
    let archive: ExtensionArchive
    try {
      archive = JSON.parse(readFileSync(path, 'utf8')) as ExtensionArchive
    } catch {
      lastIssues = [`archive is not valid JSON: ${name}`]
      continue
    }
    const inspection = inspectExtensionArchive(archive)
    if (!inspection.ok) {
      lastIssues = [...inspection.issues]
      continue
    }
    if (inspection.archiveDigest !== descriptor.publisher.digest) {
      lastIssues = [
        `archive digest ${inspection.archiveDigest} does not match the descriptor's bound digest ${descriptor.publisher.digest}`,
      ]
      continue
    }
    matched = { archive, path }
    break
  }
  if (!matched)
    return fail(plugin, `archive verification failed for ${plugin}: ${lastIssues.join('; ')}`)
  if (canonicalJsonV1(matched.archive.manifest) !== canonicalJsonV1(descriptor.manifest))
    return fail(plugin, `descriptor manifest does not match the archive manifest for ${plugin}`)
  return {
    staged: { descriptor, archive: matched.archive, stagingPath: dir, archivePath: matched.path },
  }
}

/**
 * Verifies every staged pair under the policy's staging area. Never
 * throws: a missing or garbage staging area yields diagnostics, not a
 * crash (CMS startup independence).
 */
export function discoverStagedPackages(policy: ExtensionDeploymentPolicy): PackageDiscovery {
  const diagnostics: StagedPackageDiagnostic[] = []
  const packages: StagedPackage[] = []
  const seen = new Set<string>()
  let descriptorFiles: string[] = []
  try {
    descriptorFiles = findDescriptorFiles(policy.stagingDir)
  } catch (error) {
    diagnostics.push({
      plugin: null,
      message: `staging area unreadable: ${redact(String(error)) as string}`,
    })
    return { packages, diagnostics }
  }
  for (const descriptorPath of descriptorFiles) {
    const outcome = verifyStagedPair(policy, descriptorPath)
    if (outcome.diagnostic) {
      diagnostics.push(outcome.diagnostic)
      continue
    }
    const staged = outcome.staged!
    if (seen.has(staged.descriptor.plugin)) {
      diagnostics.push({
        plugin: staged.descriptor.plugin,
        message: `duplicate staged pair for ${staged.descriptor.plugin}; keeping the first`,
      })
      continue
    }
    seen.add(staged.descriptor.plugin)
    packages.push(staged)
  }
  return { packages, diagnostics }
}

/* ------------------------------------------------------------------ */
/* Runtime                                                             */
/* ------------------------------------------------------------------ */

export type ActivePackagePointer = {
  plugin: string
  digest: string
  release: string
  dir: string
  activatedAt: string
}

type PluginRuntimeState = {
  staged: StagedPackage
  session: PackageWorkerSession | null
  breaker: PackageCircuitBreaker
  /** Invokes currently holding a concurrency slot. */
  active: number
  /** FIFO of invokes waiting for a slot; a freed slot is handed to the head. */
  waiters: Array<() => void>
  launchPromise: Promise<PackageWorkerSession> | null
  lastError: string | null
}

const digestDirName = (digest: string) => digest.replace('sha256:', '').slice(0, 16)

export class PackageRuntime {
  private readonly policy: ResolvedWorkerPolicy
  private readonly plugins = new Map<string, PluginRuntimeState>()
  private discoveryDiagnostics: StagedPackageDiagnostic[] = []
  private discovered = false
  /**
   * A07-fix: resolver for the records-channel handler a new worker
   * session is launched with, attached by service composition (see
   * package-records.ts `attachPackageRecordsChannel`). Null until a
   * composition attaches one: workers launched before that answer
   * records frames `records.store_unavailable`, fail closed.
   */
  private recordsHandlerResolver:
    | ((plugin: string) => PackageRecordsFrameHandler | undefined)
    | null = null

  constructor(private readonly deployment: ExtensionDeploymentPolicy) {
    this.policy = resolveWorkerPolicy(deployment.worker)
  }

  /**
   * A07-fix: attach the resolver new worker sessions draw their
   * records handler from. Idempotent — the latest composition wins.
   *
   * A07-fix-2: the attach also rebinds sessions that are already
   * live. A session resolves its handler at launch, so a worker
   * launched before the first records composition ran in this
   * process (an enable or a health probe ahead of any invoke)
   * would otherwise serve `records.store_unavailable` until its
   * next relaunch — channel availability depending on request
   * ordering (B06-rerun-3, F-11). Rebinding is safe: the host reads
   * the session's handler at frame time, and a resolver that has no
   * handler for a plugin never clears the one a session holds.
   */
  attachRecordsHandlers(resolve: (plugin: string) => PackageRecordsFrameHandler | undefined): void {
    this.recordsHandlerResolver = resolve
    for (const [plugin, state] of this.plugins) {
      const session = state.session
      if (!session?.alive) continue
      const handler = resolve(plugin)
      if (handler) session.recordsHandler = handler
    }
  }

  /** Diagnostics from the most recent discovery scan. */
  diagnostics(): readonly StagedPackageDiagnostic[] {
    return this.discoveryDiagnostics
  }

  /** (Re)scan the staging area; verified packages become known to the runtime. */
  refreshDiscovery(): PackageDiscovery {
    const discovery = discoverStagedPackages(this.deployment)
    this.discoveryDiagnostics = discovery.diagnostics
    for (const staged of discovery.packages) {
      const existing = this.plugins.get(staged.descriptor.plugin)
      if (existing) {
        existing.staged = staged
      } else {
        this.plugins.set(staged.descriptor.plugin, {
          staged,
          session: null,
          breaker: new PackageCircuitBreaker(
            this.policy.breaker.failureThreshold,
            this.policy.breaker.cooldownMs,
          ),
          active: 0,
          waiters: [],
          launchPromise: null,
          lastError: null,
        })
      }
    }
    this.discovered = true
    return discovery
  }

  private ensureDiscovered(): void {
    if (!this.discovered) this.refreshDiscovery()
  }

  stagedPackage(plugin: string): StagedPackage | null {
    this.ensureDiscovered()
    return this.plugins.get(plugin)?.staged ?? null
  }

  descriptorFor(plugin: string): ExtensionDescriptorV1 | null {
    return this.stagedPackage(plugin)?.descriptor ?? null
  }

  knownPlugins(): string[] {
    this.ensureDiscovered()
    return [...this.plugins.keys()]
  }

  /**
   * Registers every verified staged package into a lifecycle service
   * as a trusted-package candidate whose hooks run the supervised
   * process. Static entries are untouched; packages the lifecycle
   * already knows keep their records (discover is idempotent there).
   */
  registerInto(service: ExtensionLifecycleService): void {
    this.refreshDiscovery()
    for (const state of this.plugins.values()) {
      const plugin = state.staged.descriptor.plugin
      const candidate: DiscoveredExtension = {
        manifest: state.staged.descriptor.manifest,
        source: 'trusted-package',
        trusted: true,
        hooks: {
          migrate: async () => {
            await this.prepare(plugin)
          },
          onEnable: async () => {
            await this.activateForEnable(plugin)
          },
          onDisable: async () => {
            await this.stopWorker(plugin)
          },
          health: async () => this.health(plugin),
          onUninstall: async () => {
            await this.removeRuntime(plugin)
          },
        },
      }
      service.discover(candidate)
    }
  }

  private pluginDir(plugin: string): string {
    return join(this.deployment.runtimeDir, plugin)
  }

  private versionDir(plugin: string, digest: string): string {
    return join(this.pluginDir(plugin), 'versions', digestDirName(digest))
  }

  /** Materializes the staged pair's bytes into the runtime area. */
  async prepare(plugin: string): Promise<ActivePackagePointer> {
    const state = this.requireState(plugin)
    const { descriptor, archive } = state.staged
    const dir = this.versionDir(plugin, descriptor.publisher.digest)
    await mkdir(dir, { recursive: true })
    for (const file of archive.files) {
      const target = join(dir, file.path)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, file.contents, 'utf8')
    }
    await writeFile(join(dir, 'descriptor.json'), `${canonicalJsonV1(descriptor)}\n`, 'utf8')
    // The SDK the plugin imports is the host's own package, linked in —
    // the worker resolves exactly the SDK build the host ships.
    const sdkLink = join(dir, 'node_modules', '@renegade', 'extension-sdk')
    await mkdir(dirname(sdkLink), { recursive: true })
    if (!existsSync(sdkLink)) await symlink(this.policy.sdkPackageDir, sdkLink, 'junction')
    return {
      plugin,
      digest: descriptor.publisher.digest,
      release: descriptor.versions.release,
      dir,
      activatedAt: new Date().toISOString(),
    }
  }

  private async readPointer(plugin: string, name: string): Promise<ActivePackagePointer | null> {
    try {
      return JSON.parse(
        await readFile(join(this.pluginDir(plugin), name), 'utf8'),
      ) as ActivePackagePointer
    } catch {
      return null
    }
  }

  private async writePointer(plugin: string, name: string, pointer: ActivePackagePointer) {
    const target = join(this.pluginDir(plugin), name)
    const temp = `${target}.${process.pid}.tmp`
    await writeFile(temp, `${JSON.stringify(pointer, null, 2)}\n`, 'utf8')
    await rename(temp, target)
  }

  private async flipCurrentSymlink(plugin: string, pointer: ActivePackagePointer) {
    const link = join(this.pluginDir(plugin), 'current')
    const temp = join(this.pluginDir(plugin), `.current.${process.pid}.tmp`)
    await rm(temp, { force: true })
    await symlink(pointer.dir, temp, 'junction')
    await rename(temp, link)
  }

  /**
   * Activates the staged digest for a plugin: the candidate worker is
   * launched and must complete the handshake BEFORE the atomic pointer
   * flips and the previous worker stops. A failed candidate leaves
   * the running version and the pointer untouched.
   */
  async activate(plugin: string): Promise<ActivePackagePointer> {
    const state = this.requireState(plugin)
    const pointer = await this.prepare(plugin)
    const current = await this.readPointer(plugin, 'current.json')
    if (
      state.session?.alive &&
      state.session.digest === pointer.digest &&
      current?.digest === pointer.digest
    )
      return current
    const session = await this.launchSession(state, pointer)
    const previousSession = state.session
    state.session = session
    if (current && current.digest !== pointer.digest)
      await this.writePointer(plugin, 'previous.json', current)
    await this.writePointer(plugin, 'current.json', pointer)
    await this.flipCurrentSymlink(plugin, pointer)
    if (previousSession && previousSession !== session)
      await previousSession.stop(this.policy.shutdownGraceMs)
    return pointer
  }

  /**
   * Enable-time activation (A06-fix, B07 F-07): when a release is
   * already live — a current pointer exists — enabling relaunches THAT
   * release from its pointer. A merely staged successor stays inert
   * until the upgrade action runs stageAndActivate: before this split,
   * enable activated whatever pair was staged, so a staged successor
   * could take over (or, once the lifecycle judged the installed
   * release, brick) a routine disable→enable cycle. Only a first
   * activation (no pointer yet) activates the staged pair.
   */
  private async activateForEnable(plugin: string): Promise<void> {
    const current = await this.currentPointer(plugin)
    if (current) {
      await this.ensureSession(plugin)
      return
    }
    await this.activate(plugin)
  }

  /**
   * Stages whatever pair is currently in the staging area for the
   * plugin and activates it (the deployment-side upgrade path).
   */
  async stageAndActivate(plugin: string): Promise<ActivePackagePointer> {
    this.refreshDiscovery()
    return this.activate(plugin)
  }

  /** Flips the pointer back to the previous digest and runs it. */
  async rollback(plugin: string): Promise<ActivePackagePointer> {
    const state = this.requireState(plugin)
    const previous = await this.readPointer(plugin, 'previous.json')
    if (!previous) throw new Error(`no previous version to roll back to for ${plugin}`)
    const current = await this.readPointer(plugin, 'current.json')
    const session = await this.launchSession(state, previous)
    const previousSession = state.session
    state.session = session
    if (current) await this.writePointer(plugin, 'previous.json', current)
    await this.writePointer(plugin, 'current.json', previous)
    await this.flipCurrentSymlink(plugin, previous)
    if (previousSession && previousSession !== session)
      await previousSession.stop(this.policy.shutdownGraceMs)
    return previous
  }

  async currentPointer(plugin: string): Promise<ActivePackagePointer | null> {
    return this.readPointer(plugin, 'current.json')
  }

  /**
   * Both release pointers for a plugin (A06 Extension Center): the
   * running release and the release a rollback would restore. Nulls are
   * reported as-is — no pointer means no such release exists.
   */
  async pointers(
    plugin: string,
  ): Promise<{ current: ActivePackagePointer | null; previous: ActivePackagePointer | null }> {
    return {
      current: await this.readPointer(plugin, 'current.json'),
      previous: await this.readPointer(plugin, 'previous.json'),
    }
  }

  /**
   * The descriptor a pointer's worker must answer to is the one
   * materialized beside its code — the same bytes the worker reads —
   * verified against the pointer's digest before launch.
   */
  private async descriptorForPointer(
    pointer: ActivePackagePointer,
  ): Promise<ExtensionDescriptorV1> {
    const parsed = JSON.parse(
      await readFile(join(pointer.dir, 'descriptor.json'), 'utf8'),
    ) as ExtensionDescriptorV1
    if (parsed?.publisher?.digest !== pointer.digest)
      throw new PackageWorkerError(
        `materialized descriptor for ${pointer.plugin} does not match pointer digest ${pointer.digest}`,
        'launch',
      )
    return parsed
  }

  private async launchSession(
    state: PluginRuntimeState,
    pointer: ActivePackagePointer,
  ): Promise<PackageWorkerSession> {
    const descriptor = await this.descriptorForPointer(pointer)
    // Egress resolution (A08-fix): catalogue egress (manifest budget +
    // the network.egress grant, review-governed) opens the guard
    // entirely; otherwise the deployment's own bindings for this
    // plugin open exactly the bound endpoints; otherwise the guard
    // denies everything. The three modes are never merged — a bound
    // endpoint does not become general egress, and catalogue egress
    // is not required to reach a bound endpoint.
    const binding = this.deployment.bindings?.[pointer.plugin]
    const boundEndpoints = (binding?.endpoints ?? [])
      .map((raw) => parseBoundEndpoint(raw))
      .filter((entry): entry is BoundEndpoint => entry !== null)
    const session = await PackageWorkerSession.launch({
      plugin: pointer.plugin,
      descriptor,
      packageDir: pointer.dir,
      runtimeDir: this.pluginDir(pointer.plugin),
      recordsHandler: this.recordsHandlerResolver?.(pointer.plugin),
      egress: egressGrantedFor(descriptor)
        ? 'granted'
        : boundEndpoints.length > 0
          ? 'bound'
          : 'denied',
      boundEndpoints: boundEndpoints.map((entry) => entry.raw),
      workerEnv: binding?.env ?? {},
      policy: this.policy,
    })
    session.onClose(() => {
      if (state.session === session) state.session = null
    })
    return session
  }

  private async ensureSession(plugin: string): Promise<PackageWorkerSession> {
    const state = this.requireState(plugin)
    if (state.session?.alive) return state.session
    if (state.launchPromise) return state.launchPromise
    const pointer = (await this.readPointer(plugin, 'current.json')) ?? (await this.prepare(plugin))
    if (!existsSync(pointer.dir)) await this.prepare(plugin)
    state.launchPromise = this.launchSession(state, pointer)
      .then((session) => {
        state.session = session
        state.launchPromise = null
        return session
      })
      .catch((error) => {
        state.launchPromise = null
        state.lastError = error instanceof Error ? error.message : String(error)
        throw error
      })
    return state.launchPromise
  }

  /** Stops the worker (operator restart / disable). The pointer stays. */
  async stopWorker(plugin: string): Promise<void> {
    const state = this.plugins.get(plugin)
    if (!state?.session) return
    const session = state.session
    state.session = null
    await session.stop(this.policy.shutdownGraceMs)
  }

  /** Drops the live session immediately; the next invoke relaunches. */
  async restartWorker(plugin: string): Promise<void> {
    const state = this.plugins.get(plugin)
    if (!state?.session) return
    const session = state.session
    state.session = null
    session.kill()
  }

  sessionSocketPath(plugin: string): string | null {
    const state = this.plugins.get(plugin)
    return state?.session?.alive ? state.session.socketPath : null
  }

  async health(
    plugin: string,
  ): Promise<{ status: 'healthy' | 'degraded' | 'failed'; detail?: string }> {
    const state = this.plugins.get(plugin)
    if (!state) return { status: 'failed', detail: `unknown package: ${plugin}` }
    if (state.breaker.open) return { status: 'degraded', detail: 'circuit breaker open' }
    try {
      // A package whose record says enabled but whose worker is gone
      // (host restart, crash) recovers here: the probe relaunches and
      // re-handshakes before it may report healthy.
      const session = await this.ensureSession(plugin)
      const ok = await session.ping(1_000)
      return ok
        ? { status: 'healthy' }
        : { status: 'degraded', detail: 'worker did not answer a health ping' }
    } catch (error) {
      return {
        status: 'failed',
        detail: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /**
   * Dispatches one invoke to the package's worker under the frozen
   * budgets: circuit breaker first, then the manifest's concurrency
   * bound (excess load waits up to the queue limit, then retry_later),
   * then the read/command timeout. A timeout poisons the session — a
   * wedged worker is closed, never trusted with the next call.
   */
  async invoke(
    plugin: string,
    message: InvokeMessageV1,
    commandKind: 'read' | 'command',
  ): Promise<InvokeResponseV1> {
    const state = this.requireState(plugin)
    const blocked = state.breaker.check()
    if (blocked)
      // Breaker open = the package is down, not merely busy: the
      // status is `unavailable`, carrying the contract's retry
      // guidance (`retry_later` is reserved for transient contention —
      // a saturated queue or a duplicate still in flight).
      return {
        v: 1,
        id: message.id,
        status: 'unavailable',
        code: 'protocol.unavailable',
        correlationId: message.id,
        retryAfterSeconds: blocked.retryAfterSeconds,
      }
    const limit = Math.max(1, state.staged.descriptor.manifest.budget.concurrency)
    const acquired = await this.acquireSlot(state, limit)
    if (!acquired)
      return {
        v: 1,
        id: message.id,
        status: 'retry_later',
        code: 'protocol.retry_later',
        correlationId: message.id,
        retryAfterSeconds: 1,
      }
    const timeoutMs =
      commandKind === 'read' ? this.policy.readTimeoutMs : this.policy.commandTimeoutMs
    try {
      const session = await this.ensureSession(plugin)
      const response = await session.invoke(message, timeoutMs)
      state.breaker.recordSuccess()
      return response
    } catch (error) {
      state.breaker.recordFailure()
      if (error instanceof PackageWorkerError && error.kind === 'timeout') {
        // A wedged worker is closed, not retried in place.
        await this.restartWorker(plugin)
        return {
          v: 1,
          id: message.id,
          status: 'retry_later',
          code: 'protocol.retry_later',
          correlationId: message.id,
          retryAfterSeconds: 1,
        }
      }
      return {
        v: 1,
        id: message.id,
        status: 'unavailable',
        code: 'protocol.unavailable',
        correlationId: message.id,
      }
    } finally {
      this.releaseSlot(state)
    }
  }

  /** True when a slot was taken (or handed over); false when the queue is full. */
  private acquireSlot(state: PluginRuntimeState, limit: number): Promise<boolean> {
    if (state.active < limit) {
      state.active += 1
      return Promise.resolve(true)
    }
    if (state.waiters.length >= this.policy.queueLimit) return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
      state.waiters.push(() => resolve(true))
    })
  }

  private releaseSlot(state: PluginRuntimeState): void {
    const next = state.waiters.shift()
    if (next)
      next() // the slot transfers; `active` is unchanged
    else state.active -= 1
  }

  /**
   * Delivers a committed fact to the worker; the ack arrives only
   * after the worker commits it. A refusal carries its reason
   * (A08-fix-2): the delivery pump records it on the delivery row,
   * so an undeliverable event — a package with no onEvent hook is
   * the canonical case — is diagnosable from the row and the
   * dead-letter alert, not just from worker stderr.
   */
  async deliverEvent(
    plugin: string,
    event: EventMessageV1,
  ): Promise<{ delivered: boolean; duplicate: boolean; error?: string }> {
    try {
      const session = await this.ensureSession(plugin)
      const result = await session.deliverEvent(event, this.policy.commandTimeoutMs)
      return { delivered: true, duplicate: result.duplicate }
    } catch (error) {
      return {
        delivered: false,
        duplicate: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  private async removeRuntime(plugin: string): Promise<void> {
    await this.stopWorker(plugin)
    await rm(this.pluginDir(plugin), { recursive: true, force: true })
    this.plugins.delete(plugin)
  }

  async shutdown(): Promise<void> {
    for (const state of this.plugins.values()) {
      if (state.session) {
        const session = state.session
        state.session = null
        await session.stop(this.policy.shutdownGraceMs)
      }
    }
  }

  private requireState(plugin: string): PluginRuntimeState {
    this.ensureDiscovered()
    const state = this.plugins.get(plugin)
    if (!state) throw new Error(`unknown staged package: ${plugin}`)
    return state
  }
}

/**
 * Catalogue network egress is granted only at the intersection of the
 * manifest's declared shape (an external provider budget) and its own
 * requested permissions: the descriptor must request the frozen
 * catalogue grant `network.egress`, which the recorded review then
 * governs like any other host grant. This governs reach to *external
 * providers*. It is not the only egress there is: endpoints bound in
 * deployment policy for the plugin (its own database is the canonical
 * case) are deployment-granted separately — see
 * {@link PackageDeploymentBinding} and the launch resolution in
 * `launchSession` (A08-fix, F-04). Anything neither granted nor bound
 * runs with the bootstrap's egress guard fully active.
 */
const egressGrantedFor = (descriptor: ExtensionDescriptorV1): boolean =>
  descriptor.manifest.budget.externalProvider === true &&
  descriptor.manifest.permissions.includes('network.egress')

/* ------------------------------------------------------------------ */
/* Shared runtime (admin route)                                        */
/* ------------------------------------------------------------------ */

/**
 * Deployment policy from the environment. Paths and publisher pins
 * come from deployment configuration only — never from a request.
 * Unset staging dir = the feature is off and the CMS behaves exactly
 * as before A04.
 */
export function deploymentPolicyFromEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): ExtensionDeploymentPolicy | null {
  const stagingDir = env.RENEGADE_EXTENSION_STAGING_DIR
  if (!stagingDir) return null
  const runtimeDir =
    env.RENEGADE_EXTENSION_RUNTIME_DIR ?? join(dirname(stagingDir), 'extension-runtime')
  const pinnedPublishers = (env.RENEGADE_EXTENSION_PUBLISHERS ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  return { stagingDir, runtimeDir, pinnedPublishers, bindings: bindingsFromEnvironment(env) }
}

/**
 * Per-plugin deployment bindings from `RENEGADE_EXTENSION_BINDINGS`:
 * a JSON object mapping plugin keys to `{ endpoints, env }`. This is
 * operator/deployment configuration, like the staging dir itself —
 * never request data. Malformed JSON or malformed entries yield no
 * bindings (fail closed: an unparsable binding grants nothing), with
 * a warning on the host log.
 */
function bindingsFromEnvironment(
  env: NodeJS.ProcessEnv,
): Readonly<Record<string, PackageDeploymentBinding>> {
  const raw = env.RENEGADE_EXTENSION_BINDINGS
  if (!raw) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    console.warn('[extensions] RENEGADE_EXTENSION_BINDINGS is not valid JSON; bindings ignored')
    return {}
  }
  if (!isRecord(parsed)) {
    console.warn('[extensions] RENEGADE_EXTENSION_BINDINGS must be a JSON object; bindings ignored')
    return {}
  }
  const bindings: Record<string, PackageDeploymentBinding> = {}
  for (const [plugin, value] of Object.entries(parsed)) {
    if (!isRecord(value)) continue
    const endpoints = Array.isArray(value.endpoints)
      ? value.endpoints.filter(
          (entry): entry is string =>
            typeof entry === 'string' && parseBoundEndpoint(entry) !== null,
        )
      : []
    const workerEnv: Record<string, string> = {}
    if (isRecord(value.env))
      for (const [key, entry] of Object.entries(value.env))
        if (typeof entry === 'string') workerEnv[key] = entry
    if (endpoints.length === 0 && Object.keys(workerEnv).length === 0) continue
    bindings[plugin] = {
      ...(endpoints.length ? { endpoints } : {}),
      ...(Object.keys(workerEnv).length ? { env: workerEnv } : {}),
    }
  }
  return bindings
}

let sharedRuntime: PackageRuntime | null | undefined

/** Process-wide runtime for the admin route; workers outlive single requests. */
export function sharedPackageRuntime(): PackageRuntime | null {
  if (sharedRuntime !== undefined) return sharedRuntime
  const policy = deploymentPolicyFromEnvironment()
  sharedRuntime = policy ? new PackageRuntime(policy) : null
  if (sharedRuntime) {
    const discovery = sharedRuntime.refreshDiscovery()
    for (const diagnostic of discovery.diagnostics)
      console.warn(
        `[extensions] staged package refused: ${diagnostic.plugin ?? '(unknown)'} — ${diagnostic.message}`,
      )
  }
  return sharedRuntime
}
