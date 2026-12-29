import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, type Server, type Socket } from 'node:net'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { redact } from '../core/logging'
import {
  PROTOCOL_BUDGETS_V1,
  canonicalJsonV1,
  validateProtocolMessageV1,
  type ExtensionDescriptorV1,
  type EventMessageV1,
  type HelloMessageV1,
  type InvokeMessageV1,
  type InvokeResponseV1,
  type RecordsRequestFrameV1,
  type RecordsResultFrameV1,
} from './contract-v1'

/**
 * EXTENSION-PRO A04 — the supervised process boundary for independently
 * released packages.
 *
 * One private local process per package, spawned by the host with a
 * scrubbed environment (constructed from an allowlist — the CMS
 * database credentials and host secrets are never inherited) and, when
 * the platform supports it, Node's permission model restricting the
 * worker's filesystem to its own package directory plus the SDK, with
 * child processes and worker threads denied. Host and worker speak
 * protocol v1 over a restricted Unix socket: the worker connects back
 * to a socket only the host created, authenticates with a per-launch
 * secret the host wrote to a 0600 file inside the package's private
 * runtime directory, and must complete the frozen hello/describe
 * handshake — validated against the reviewed descriptor — before any
 * invoke is dispatched. Calls are denied until validation completes,
 * on every startup and every reconnect.
 *
 * The worker never receives the CMS database credentials, a browser
 * token, a provider key or an admin password: the only secret it ever
 * sees is its own per-launch channel token.
 */

export type PackageWorkerPolicy = {
  /** Interactive read budget (frozen default: PROTOCOL_BUDGETS_V1.interactiveReadMs). */
  readTimeoutMs?: number
  /** Durable command acknowledgment budget (frozen default: PROTOCOL_BUDGETS_V1.durableCommandAckMs). */
  commandTimeoutMs?: number
  /** Largest single protocol frame, bytes (frozen default: PROTOCOL_BUDGETS_V1.maxMessageBytes). */
  maxMessageBytes?: number
  /** How long connect + auth + hello + describe may take before the launch fails. */
  handshakeTimeoutMs?: number
  /** Grace period between the shutdown frame and SIGKILL. */
  shutdownGraceMs?: number
  /** Waiting invokes beyond the manifest concurrency before retry_later. */
  queueLimit?: number
  breaker?: { failureThreshold?: number; cooldownMs?: number }
  /** Spawn workers under Node's permission model (default true). */
  restrictOsAccess?: boolean
  /** Node binary for workers (default: the host's own). */
  nodePath?: string
  /** Worker bootstrap path (default: the in-tree package-worker-bootstrap.mjs). */
  bootstrapPath?: string
  /** Host SDK package directory linked into each package runtime (default: in-tree packages/extension-sdk). */
  sdkPackageDir?: string
}

export type ResolvedWorkerPolicy = {
  readTimeoutMs: number
  commandTimeoutMs: number
  maxMessageBytes: number
  handshakeTimeoutMs: number
  shutdownGraceMs: number
  queueLimit: number
  breaker: { failureThreshold: number; cooldownMs: number }
  restrictOsAccess: boolean
  nodePath: string
  bootstrapPath: string
  sdkPackageDir: string
}

const moduleDir = dirname(fileURLToPath(import.meta.url))

export const resolveWorkerPolicy = (policy: PackageWorkerPolicy = {}): ResolvedWorkerPolicy => ({
  readTimeoutMs: policy.readTimeoutMs ?? PROTOCOL_BUDGETS_V1.interactiveReadMs,
  commandTimeoutMs: policy.commandTimeoutMs ?? PROTOCOL_BUDGETS_V1.durableCommandAckMs,
  maxMessageBytes: policy.maxMessageBytes ?? PROTOCOL_BUDGETS_V1.maxMessageBytes,
  handshakeTimeoutMs: policy.handshakeTimeoutMs ?? 10_000,
  shutdownGraceMs: policy.shutdownGraceMs ?? 2_000,
  queueLimit: policy.queueLimit ?? 8,
  breaker: {
    failureThreshold: policy.breaker?.failureThreshold ?? 3,
    cooldownMs: policy.breaker?.cooldownMs ?? 30_000,
  },
  restrictOsAccess: policy.restrictOsAccess ?? true,
  nodePath: policy.nodePath ?? process.execPath,
  bootstrapPath:
    policy.bootstrapPath ??
    process.env.RENEGADE_EXTENSION_WORKER_BOOTSTRAP ??
    join(moduleDir, 'package-worker-bootstrap.mjs'),
  sdkPackageDir:
    policy.sdkPackageDir ?? join(moduleDir, '..', '..', '..', 'packages', 'extension-sdk'),
})

export class PackageWorkerError extends Error {
  constructor(
    message: string,
    readonly kind: 'unavailable' | 'timeout' | 'launch' | 'protocol',
  ) {
    super(message)
    this.name = 'PackageWorkerError'
  }
}

const unavailable = (message: string) => new PackageWorkerError(message, 'unavailable')

/* ------------------------------------------------------------------ */
/* Circuit breaker                                                     */
/* ------------------------------------------------------------------ */

/**
 * Per-package circuit breaker (workbook protocol budgets: repeated
 * failures circuit-break). Consecutive failures open it; while open,
 * invokes fail fast with retry guidance; after the cooldown a single
 * half-open trial decides whether it closes again.
 */
export class PackageCircuitBreaker {
  private failures = 0
  private openedAt: number | null = null
  private halfOpenInFlight = false

  constructor(
    private readonly threshold: number,
    private readonly cooldownMs: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Null when a call may proceed; otherwise the seconds to wait. */
  check(): { retryAfterSeconds: number } | null {
    if (this.openedAt === null) return null
    const elapsed = this.now() - this.openedAt
    if (elapsed < this.cooldownMs)
      return { retryAfterSeconds: Math.max(1, Math.ceil((this.cooldownMs - elapsed) / 1000)) }
    if (this.halfOpenInFlight) return { retryAfterSeconds: 1 }
    this.halfOpenInFlight = true
    return null
  }

  recordSuccess(): void {
    this.failures = 0
    this.openedAt = null
    this.halfOpenInFlight = false
  }

  recordFailure(): void {
    this.halfOpenInFlight = false
    this.failures += 1
    if (this.failures >= this.threshold) this.openedAt = this.now()
  }

  get open(): boolean {
    return this.openedAt !== null && this.now() - this.openedAt < this.cooldownMs
  }
}

/* ------------------------------------------------------------------ */
/* Framed channel                                                      */
/* ------------------------------------------------------------------ */

type Frame = Record<string, unknown>

/**
 * Newline-delimited JSON frames over the socket, with the frozen
 * message budget enforced in both directions: an oversized frame is a
 * protocol violation and closes the channel. Frames that arrive while
 * no handler is registered are buffered and replayed to the next
 * handler, so the handshake cannot lose a frame to a registration race.
 */
class WorkerChannel {
  private buffer = ''
  private backlog: Frame[] = []
  private closed = false
  private readonly messageHandlers = new Set<(frame: Frame) => void>()
  private readonly closeHandlers = new Set<() => void>()

  constructor(
    private readonly socket: Socket,
    private readonly maxMessageBytes: number,
  ) {
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => this.ingest(chunk))
    socket.on('error', () => this.markClosed())
    socket.on('close', () => this.markClosed())
  }

  private ingest(chunk: string): void {
    this.buffer += chunk
    for (;;) {
      const newline = this.buffer.indexOf('\n')
      if (newline === -1) {
        if (this.buffer.length > this.maxMessageBytes) {
          this.socket.destroy()
          this.markClosed()
        }
        return
      }
      const line = this.buffer.slice(0, newline)
      this.buffer = this.buffer.slice(newline + 1)
      if (!line.trim()) continue
      if (Buffer.byteLength(line, 'utf8') > this.maxMessageBytes) {
        this.socket.destroy()
        this.markClosed()
        return
      }
      let frame: Frame
      try {
        frame = JSON.parse(line) as Frame
      } catch {
        this.socket.destroy()
        this.markClosed()
        return
      }
      if (this.messageHandlers.size === 0) {
        this.backlog.push(frame)
        continue
      }
      for (const handler of this.messageHandlers) handler(frame)
    }
  }

  send(frame: Frame): void {
    if (this.closed) throw unavailable('worker channel is closed')
    const line = `${JSON.stringify(frame)}\n`
    if (Buffer.byteLength(line, 'utf8') > this.maxMessageBytes)
      throw new PackageWorkerError('protocol frame exceeds the frozen message budget', 'protocol')
    this.socket.write(line)
  }

  onMessage(handler: (frame: Frame) => void): void {
    this.messageHandlers.add(handler)
    if (this.backlog.length) {
      const replay = this.backlog
      this.backlog = []
      for (const frame of replay) handler(frame)
    }
  }

  offMessage(handler: (frame: Frame) => void): void {
    this.messageHandlers.delete(handler)
  }

  onClose(handler: () => void): void {
    if (this.closed) handler()
    else this.closeHandlers.add(handler)
  }

  get isClosed(): boolean {
    return this.closed
  }

  close(): void {
    this.socket.destroy()
    this.markClosed()
  }

  private markClosed(): void {
    if (this.closed) return
    this.closed = true
    for (const handler of this.closeHandlers) handler()
  }
}

/* ------------------------------------------------------------------ */
/* Worker session                                                      */
/* ------------------------------------------------------------------ */

/**
 * A07-fix: the host-side answerer for worker records frames. The
 * runtime supplies one per launch (composed from the lifecycle
 * service and the A07 surface service); the session only routes
 * frames to it and returns its result frames. A launch without a
 * handler answers every records frame `records.store_unavailable` —
 * the channel fails closed, never a silent empty read.
 */
export type PackageRecordsFrameHandler = (
  frame: RecordsRequestFrameV1,
) => Promise<RecordsResultFrameV1>

export type WorkerLaunchSpec = {
  plugin: string
  descriptor: ExtensionDescriptorV1
  /** A07-fix: records-channel answerer for this worker (see PackageRecordsFrameHandler). */
  recordsHandler?: PackageRecordsFrameHandler
  /** Materialized, digest-verified package directory the worker runs from. */
  packageDir: string
  /** Private runtime directory for the plugin (socket + token live here). */
  runtimeDir: string
  /**
   * The worker's network posture, resolved by the runtime (A08-fix):
   * - `granted` — catalogue egress: the manifest's external-provider
   *   budget plus the review-governed `network.egress` grant. No guard.
   * - `bound` — deployment-bound egress: the guard stays up and opens
   *   exactly `boundEndpoints` (the package's own deployment-bound
   *   infrastructure, e.g. its database). Everything else denied.
   * - `denied` — no egress of either kind. The guard denies all of it.
   */
  egress: 'granted' | 'bound' | 'denied'
  /** Canonical bound-endpoint strings (`tcp://host:port` / `unix://path`); bound mode only. */
  boundEndpoints?: readonly string[]
  /**
   * Environment the deployment binding supplies to this worker (its
   * database connection settings and the like). Operator policy data,
   * merged into the constructed environment — the host's own
   * environment still never crosses.
   */
  workerEnv?: Readonly<Record<string, string>>
  policy: ResolvedWorkerPolicy
}

type PendingInvoke = {
  resolve: (response: InvokeResponseV1) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}
type PendingEvent = {
  resolve: (result: { duplicate: boolean }) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export class PackageWorkerSession {
  private readonly pendingInvokes = new Map<string, PendingInvoke>()
  private readonly pendingEvents = new Map<string, PendingEvent>()
  private readonly pendingPings = new Map<string, { resolve: () => void; timer: NodeJS.Timeout }>()
  private readonly frameWaiters = new Set<{
    predicate: (frame: Frame) => boolean
    resolve: (frame: Frame) => void
    reject: (error: Error) => void
  }>()
  /**
   * Frames that arrived before any waiter wanted them (hello and
   * describe are sent back-to-back; the describe frame can land while
   * the hello waiter is still resolving). Bounded; waiters scan it
   * before registering.
   */
  private readonly frameLog: Frame[] = []
  private exitCode: number | null = null
  private stderrTail: string
  private closeNotified = false
  private readonly closeHandlers = new Set<() => void>()
  private helloMessage: HelloMessageV1 | null = null
  private server: Server | null = null
  /** A07-fix: records-frame answerer for this session (launch spec). */
  recordsHandler: PackageRecordsFrameHandler | null = null

  private constructor(
    readonly plugin: string,
    readonly digest: string,
    private readonly child: ChildProcess,
    private readonly channel: WorkerChannel,
    readonly socketPath: string,
    stderrSeed: string,
  ) {
    this.stderrTail = stderrSeed
    child.stderr?.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-2048)
    })
    child.on('exit', (code) => {
      this.exitCode = code
      this.channel.close()
    })
    channel.onMessage((frame) => this.route(frame))
    channel.onClose(() => this.handleClose())
  }

  static async launch(spec: WorkerLaunchSpec): Promise<PackageWorkerSession> {
    const { policy, descriptor } = spec
    await mkdir(spec.runtimeDir, { recursive: true, mode: 0o700 })
    const socketPath = join(spec.runtimeDir, 'host.sock')
    await rm(socketPath, { force: true })
    const token = randomBytes(32).toString('hex')
    const tokenFile = join(spec.runtimeDir, 'auth.token')
    await writeFile(tokenFile, `${token}\n`, { mode: 0o600 })
    await chmod(tokenFile, 0o600)

    const server = createServer()
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(socketPath, () => resolve())
    })
    await chmod(socketPath, 0o600).catch(() => undefined)

    const args: string[] = []
    if (policy.restrictOsAccess) {
      args.push(
        '--permission',
        `--allow-fs-read=${policy.bootstrapPath}`,
        `--allow-fs-read=${spec.packageDir}`,
        `--allow-fs-read=${spec.runtimeDir}`,
        `--allow-fs-read=${policy.sdkPackageDir}`,
        `--allow-fs-write=${spec.packageDir}`,
      )
    }
    args.push(
      policy.bootstrapPath,
      '--dir',
      spec.packageDir,
      '--socket',
      socketPath,
      '--token-file',
      tokenFile,
    )
    // The environment is constructed, never inherited: nothing the host
    // process holds (DATABASE_URL, PAYLOAD_SECRET, provider keys) can
    // cross into the worker. The only additions are the deployment
    // binding's own supplied values for this plugin (A08-fix) — data
    // the operator placed in deployment policy for exactly this worker.
    const suppliedEnv = Object.fromEntries(
      Object.entries(spec.workerEnv ?? {}).filter(
        // A binding supplies data for the worker; it can never rewrite
        // the host's own control variables (egress mode, plugin key).
        ([key]) => !key.startsWith('RENEGADE_EXTENSION_'),
      ),
    )
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH ?? '',
      NODE_ENV: 'production',
      RENEGADE_EXTENSION_WORKER: '1',
      RENEGADE_EXTENSION_PLUGIN: spec.plugin,
      RENEGADE_EXTENSION_EGRESS: spec.egress,
      ...(spec.egress === 'bound'
        ? { RENEGADE_EXTENSION_BOUND_ENDPOINTS: JSON.stringify([...(spec.boundEndpoints ?? [])]) }
        : {}),
      ...suppliedEnv,
    }
    const child = spawn(policy.nodePath, args, {
      cwd: spec.packageDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout?.on('data', () => undefined) // drained; workers log to stderr
    let stderrSeed = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrSeed = (stderrSeed + chunk.toString('utf8')).slice(-2048)
    })

    try {
      const channel = await acceptWorkerConnection(server, token, policy.handshakeTimeoutMs)
      const session = new PackageWorkerSession(
        spec.plugin,
        descriptor.publisher.digest,
        child,
        channel,
        socketPath,
        stderrSeed,
      )
      session.server = server
      session.recordsHandler = spec.recordsHandler ?? null
      await session.handshake(descriptor, policy.handshakeTimeoutMs)
      return session
    } catch (error) {
      child.kill('SIGKILL')
      server.close()
      await rm(socketPath, { force: true })
      const detail = error instanceof Error ? error.message : String(error)
      const stderrNote = stderrSeed.trim()
        ? `; worker stderr: ${(redact(stderrSeed.trim()) as string).slice(-400)}`
        : ''
      throw new PackageWorkerError(
        `worker launch failed for ${spec.plugin}: ${redact(detail) as string}${stderrNote}`,
        'launch',
      )
    }
  }

  /** The frozen handshake: hello + describe must match the reviewed descriptor. */
  private async handshake(descriptor: ExtensionDescriptorV1, timeoutMs: number): Promise<void> {
    const hello = await this.waitForFrame((frame) => frame.type === 'hello', timeoutMs, 'hello')
    const helloResult = validateProtocolMessageV1(hello)
    if (!helloResult.ok)
      throw new PackageWorkerError(
        `worker hello failed validation: ${helloResult.issues.map((entry) => entry.code).join(', ')}`,
        'protocol',
      )
    const message = hello as unknown as HelloMessageV1
    const mismatches: string[] = []
    if (message.plugin !== descriptor.plugin) mismatches.push('plugin')
    if (message.keyId !== descriptor.publisher.keyId) mismatches.push('keyId')
    if (message.digest !== descriptor.publisher.digest) mismatches.push('digest')
    if (message.release !== descriptor.versions.release) mismatches.push('release')
    if (message.schemaRange !== descriptor.versions.schemaRange) mismatches.push('schemaRange')
    const declared = descriptor.contributions.map((entry) => entry.id).sort()
    const offered = [...message.contributions].sort()
    if (JSON.stringify(declared) !== JSON.stringify(offered)) mismatches.push('contributions')
    if (mismatches.length)
      throw new PackageWorkerError(
        `worker hello does not match the reviewed descriptor: ${mismatches.join(', ')}`,
        'protocol',
      )
    this.helloMessage = message

    const describe = await this.waitForFrame(
      (frame) => frame.type === 'describe',
      timeoutMs,
      'describe',
    )
    const describeResult = validateProtocolMessageV1(describe)
    if (!describeResult.ok)
      throw new PackageWorkerError(
        `worker describe failed validation: ${describeResult.issues.map((entry) => entry.code).join(', ')}`,
        'protocol',
      )
    const described = (describe as { contributions?: unknown }).contributions
    if (canonicalJsonV1(described) !== canonicalJsonV1(descriptor.contributions))
      throw new PackageWorkerError(
        'worker describe does not match the reviewed descriptor contributions',
        'protocol',
      )
  }

  private waitForFrame(
    predicate: (frame: Frame) => boolean,
    timeoutMs: number,
    label: string,
  ): Promise<Frame> {
    const logged = this.frameLog.findIndex(predicate)
    if (logged !== -1) {
      const [frame] = this.frameLog.splice(logged, 1)
      return Promise.resolve(frame)
    }
    return new Promise<Frame>((resolve, reject) => {
      const waiter = {
        predicate,
        resolve: (frame: Frame) => {
          clearTimeout(timer)
          this.frameWaiters.delete(waiter)
          resolve(frame)
        },
        reject: (error: Error) => {
          clearTimeout(timer)
          this.frameWaiters.delete(waiter)
          reject(error)
        },
      }
      const timer = setTimeout(() => {
        this.frameWaiters.delete(waiter)
        reject(new PackageWorkerError(`timed out waiting for worker ${label}`, 'timeout'))
      }, timeoutMs)
      this.frameWaiters.add(waiter)
    })
  }

  private route(frame: Frame): void {
    let consumed = false
    for (const waiter of [...this.frameWaiters])
      if (waiter.predicate(frame)) {
        waiter.resolve(frame)
        consumed = true
      }
    if (!consumed && (frame.type === 'hello' || frame.type === 'describe')) {
      this.frameLog.push(frame)
      if (this.frameLog.length > 64) this.frameLog.shift()
    }
    if (frame.type === 'pong') {
      const key = String(frame.nonce ?? '')
      const pending = this.pendingPings.get(key)
      if (pending) {
        this.pendingPings.delete(key)
        clearTimeout(pending.timer)
        pending.resolve()
      }
      return
    }
    if (frame.type === 'event-ack') {
      const key = String(frame.event ?? '')
      const pending = this.pendingEvents.get(key)
      if (pending) {
        this.pendingEvents.delete(key)
        clearTimeout(pending.timer)
        if (frame.error === true)
          pending.reject(
            unavailable(
              frame.code === 'no-event-hook'
                ? `worker for ${this.plugin} has no onEvent hook: event ${key} was not consumed (no event consumer in the package)`
                : `worker failed to commit event ${key}`,
            ),
          )
        else pending.resolve({ duplicate: frame.duplicate === true })
      }
      return
    }
    if (frame.type === 'records' && typeof frame.id === 'string') {
      void this.answerRecords(frame as unknown as RecordsRequestFrameV1)
      return
    }
    if (typeof frame.id === 'string' && typeof frame.status === 'string') {
      const pending = this.pendingInvokes.get(frame.id)
      if (pending) {
        this.pendingInvokes.delete(frame.id)
        clearTimeout(pending.timer)
        pending.resolve(frame as unknown as InvokeResponseV1)
      }
    }
  }

  /**
   * A07-fix: route one worker records frame to the launch's records
   * handler and send its result frame back. The plugin scope is this
   * session's — the frame names no plugin and could not name another
   * session's. A missing handler or a handler failure answers with a
   * coded refusal; the channel never leaves a records request
   * unanswered and never invents an empty success.
   */
  private async answerRecords(frame: RecordsRequestFrameV1): Promise<void> {
    const sendResult = (result: RecordsResultFrameV1) => {
      try {
        this.channel.send(result as unknown as Frame)
      } catch {
        // The channel is gone; the worker's pending call times out
        // on its side and surfaces as a channel error there.
      }
    }
    if (!this.recordsHandler) {
      sendResult({
        v: 1,
        type: 'records-result',
        id: frame.id,
        ok: false,
        code: 'records.store_unavailable',
        message: `no records channel is attached for ${this.plugin} in this deployment; records are not served`,
      })
      return
    }
    try {
      const result = await this.recordsHandler(frame)
      sendResult({ ...result, v: 1, type: 'records-result', id: frame.id })
    } catch (error) {
      sendResult({
        v: 1,
        type: 'records-result',
        id: frame.id,
        ok: false,
        code: 'protocol.unavailable',
        message: `records channel failed for ${this.plugin}: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  }

  private handleClose(): void {
    const error = unavailable(
      `worker for ${this.plugin} disconnected (exit ${this.exitCode ?? 'unknown'})`,
    )
    for (const waiter of [...this.frameWaiters]) waiter.reject(error)
    for (const pending of this.pendingInvokes.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pendingInvokes.clear()
    for (const pending of this.pendingEvents.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pendingEvents.clear()
    for (const pending of this.pendingPings.values()) {
      clearTimeout(pending.timer)
      pending.resolve()
    }
    this.pendingPings.clear()
    if (!this.closeNotified) {
      this.closeNotified = true
      for (const handler of this.closeHandlers) handler()
    }
    this.server?.close()
  }

  onClose(handler: () => void): void {
    if (this.closeNotified) handler()
    else this.closeHandlers.add(handler)
  }

  get alive(): boolean {
    return !this.channel.isClosed && this.exitCode === null
  }

  get hello(): HelloMessageV1 | null {
    return this.helloMessage
  }

  diagnostics(): string {
    return redact(this.stderrTail.trim()) as string
  }

  async invoke(message: InvokeMessageV1, timeoutMs: number): Promise<InvokeResponseV1> {
    if (!this.alive) throw unavailable(`worker for ${this.plugin} is not running`)
    return new Promise<InvokeResponseV1>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingInvokes.delete(message.id)
        reject(
          new PackageWorkerError(
            `worker for ${this.plugin} did not answer ${message.action} within ${timeoutMs}ms`,
            'timeout',
          ),
        )
      }, timeoutMs)
      this.pendingInvokes.set(message.id, { resolve, reject, timer })
      try {
        this.channel.send(message as unknown as Frame)
      } catch (error) {
        clearTimeout(timer)
        this.pendingInvokes.delete(message.id)
        reject(error)
      }
    })
  }

  async ping(timeoutMs: number): Promise<boolean> {
    if (!this.alive) return false
    const nonce = randomBytes(8).toString('hex')
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingPings.delete(nonce)
        resolve(false)
      }, timeoutMs)
      this.pendingPings.set(nonce, { resolve: () => resolve(true), timer })
      try {
        this.channel.send({ type: 'ping', nonce })
      } catch {
        clearTimeout(timer)
        this.pendingPings.delete(nonce)
        resolve(false)
      }
    })
  }

  async deliverEvent(event: EventMessageV1, timeoutMs: number): Promise<{ duplicate: boolean }> {
    if (!this.alive) throw unavailable(`worker for ${this.plugin} is not running`)
    return new Promise<{ duplicate: boolean }>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingEvents.delete(event.event)
        reject(new PackageWorkerError(`worker did not ack event ${event.event}`, 'timeout'))
      }, timeoutMs)
      this.pendingEvents.set(event.event, { resolve, reject, timer })
      try {
        this.channel.send(event as unknown as Frame)
      } catch (error) {
        clearTimeout(timer)
        this.pendingEvents.delete(event.event)
        reject(error)
      }
    })
  }

  /** Graceful shutdown frame, then SIGTERM, then SIGKILL. */
  async stop(graceMs: number): Promise<void> {
    if (this.exitCode === null) {
      try {
        this.channel.send({ type: 'shutdown' })
      } catch {
        // Channel already gone; the signals below finish the job.
      }
      const exited = new Promise<void>((resolve) => {
        if (this.exitCode !== null) resolve()
        else this.child.once('exit', () => resolve())
      })
      const graceful = await Promise.race([
        exited.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), graceMs)),
      ])
      if (!graceful) {
        this.child.kill('SIGTERM')
        const terminated = await Promise.race([
          exited.then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500)),
        ])
        if (!terminated) this.child.kill('SIGKILL')
      }
    }
    this.channel.close()
  }

  kill(): void {
    this.child.kill('SIGKILL')
    this.channel.close()
  }
}

/**
 * Accepts connections on the host socket until the spawned worker
 * authenticates with the per-launch token. Any other connection —
 * forged token, no token, a second peer — is closed without a reply:
 * the channel is pinned to exactly one peer, the worker this host
 * spawned.
 */
const acceptWorkerConnection = (
  server: Server,
  token: string,
  timeoutMs: number,
): Promise<WorkerChannel> =>
  new Promise<WorkerChannel>((resolve, reject) => {
    let settled = false
    const deadline = setTimeout(() => {
      if (!settled) {
        settled = true
        reject(new PackageWorkerError('worker did not connect before the deadline', 'timeout'))
      }
    }, timeoutMs)
    server.on('connection', (socket: Socket) => {
      const channel = new WorkerChannel(socket, PROTOCOL_BUDGETS_V1.maxMessageBytes)
      let authenticated = false
      const authTimer = setTimeout(
        () => {
          if (!authenticated) socket.destroy()
        },
        Math.min(timeoutMs, 5_000),
      )
      const authHandler = (frame: Frame) => {
        if (authenticated) return
        if (frame.type !== 'auth' || typeof frame.token !== 'string') {
          socket.destroy()
          return
        }
        const offered = Buffer.from(frame.token)
        const expected = Buffer.from(token)
        if (offered.length !== expected.length || !timingSafeEqual(offered, expected)) {
          socket.destroy()
          return
        }
        authenticated = true
        clearTimeout(authTimer)
        channel.offMessage(authHandler)
        if (settled) {
          socket.destroy()
          return
        }
        settled = true
        clearTimeout(deadline)
        channel.send({ type: 'auth-ok' })
        resolve(channel)
      }
      channel.onMessage(authHandler)
      channel.onClose(() => clearTimeout(authTimer))
    })
    server.on('error', (error) => {
      if (!settled) {
        settled = true
        clearTimeout(deadline)
        reject(error)
      }
    })
  })
