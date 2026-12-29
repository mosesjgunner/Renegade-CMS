/**
 * EXTENSION-PRO A08: open workflows and jobs.
 *
 * A workflow binding ties a namespaced trigger (a committed-fact event
 * type, a cron schedule, or a manual fire) to one action drawn from the
 * existing registries: an AI tool dispatched through the real
 * AgentToolRuntime, a package command dispatched through the A04
 * action gateway, or a local notification. Bindings are code — they
 * are registered next to the extension that owns them, validated at
 * registration, and never accepted over the wire. What operators
 * persist is the *subscription*: which site runs a binding, which of
 * the binding's grants are approved for it, and whether a sensitive
 * binding carries a recorded approval.
 *
 * Authority at dispatch is the workbook intersection, re-checked at
 * execution time (never trusted from queue time): subscription
 * approval ∩ binding grants ∩ the lifecycle record's *granted*
 * permissions for catalogue grants (A02 recorded review). A grant
 * revoked while a run sits queued cancels the run before anything
 * dispatches. Sensitive actions (a tool declaring approval 'always',
 * a privileged descriptor command, or any restricted catalogue grant)
 * park the run in `awaiting-approval` until a recorded approval —
 * subscription-level or per-run — releases them; the dispatcher itself
 * never executes an unapproved write.
 *
 * Runs are the durable journal: the sanitized input, the captured
 * lifecycle generation + approved digest, the tool-call records and
 * the dispatch outcome are persisted on the run row, so replaying a
 * job (worker redelivery, operator replay) re-enters the state
 * machine without ever producing a second side effect. A commit fence
 * — the same discipline as A04's gateway — discards a result whose
 * plugin record moved while the action ran (disable, review,
 * revocation): the in-flight call happened, but the workflow layer
 * commits nothing on top of it, records no output and sends no
 * notification.
 *
 * Failure doctrine mirrors the runtimes this layer composes: a
 * timed-out call has an *unknown* outcome and dead-letters at once
 * (never blindly retried); clean failures retry within the binding's
 * attempt budget with backoff, then dead-letter; terminal rejections
 * (forbidden / invalid / conflict at the gateway, denied at the tool
 * dispatcher) fail without retry. Audit entries carry correlation
 * facts only — never input values — and error strings pass through
 * the host redactor before they are stored.
 */
import { randomUUID } from 'node:crypto'

import { FixedWindowRateLimiter } from '../ai/rate-limit'
import { redact } from '../core/logging'
import type { AgentToolRuntime } from './agent-runtime'
import {
  GRANT_CATALOGUE_V1,
  canonicalJsonV1,
  isCatalogueGrantV1,
  protocolDenialFromResultV1,
  type ExtensionDescriptorV1,
  type InvokeResponseV1,
} from './contract-v1'
import type { AgentRun, ToolCall } from './contracts'
import type { ExtensionRecord } from './lifecycle'
import { executeWithTimeout } from './tool-enforcement'

export class WorkflowError extends Error {
  readonly code: string
  readonly status: number
  readonly details?: readonly { field: string; message: string }[]

  constructor(
    code: string,
    message: string,
    status = 422,
    details?: readonly { field: string; message: string }[],
  ) {
    super(message)
    this.name = 'WorkflowError'
    this.code = code
    this.status = status
    this.details = details
  }
}

/* ------------------------------------------------------------------ */
/* Identity grammar (mirrors the frozen A01 grammar)                   */
/* ------------------------------------------------------------------ */

const SEGMENT = '[a-z0-9]+(?:-[a-z0-9]+)*'
const PLUGIN_KEY_PATTERN = new RegExp(`^${SEGMENT}(?:\\.${SEGMENT})+$`)
const BINDING_ID_PATTERN = new RegExp(`^${SEGMENT}(?:\\.${SEGMENT}){2,}$`)
const EVENT_TYPE_PATTERN = new RegExp(`^${SEGMENT}(?:\\.${SEGMENT})+$`)
const LOCAL_NAME_PATTERN = new RegExp(`^${SEGMENT}(?:\\.${SEGMENT})*$`)
const FIELD_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/

export const pluginOfBinding = (bindingId: string): string =>
  bindingId.split('.').slice(0, -1).join('.')

const byteLength = (value: unknown): number =>
  new TextEncoder().encode(canonicalJsonV1(value)).length

/** Sanitized workflow inputs are bounded well under the protocol message budget. */
export const MAX_WORKFLOW_INPUT_BYTES = 16_384
export const WORKFLOW_NOTIFICATION_TYPE = 'extension.workflow.completed'

/* ------------------------------------------------------------------ */
/* Bindings                                                            */
/* ------------------------------------------------------------------ */

export type WorkflowTrigger =
  | { kind: 'event'; event: string }
  | { kind: 'schedule'; cron: string }
  | { kind: 'manual' }

export type WorkflowAction =
  | { kind: 'tool'; tool: string }
  | { kind: 'command'; command: string }
  | { kind: 'notification' }

export type WorkflowInputField = {
  name: string
  type: 'text' | 'number' | 'boolean' | 'json'
  required?: boolean
  /** Text fields only; defaults to 2,000 characters. */
  maxLength?: number
}

export type WorkflowBinding = {
  /** Stable plugin-qualified ID: `<plugin>.<name>`. Never reused for a different workflow. */
  id: string
  plugin: string
  label: string
  trigger: WorkflowTrigger
  action: WorkflowAction
  /** Grants the action requires. Requests, not grants: coverage is intersected at dispatch. */
  grants: readonly string[]
  /** Declared sensitive regardless of grants/tool metadata: runs need a recorded approval. */
  sensitive?: boolean
  inputFields: readonly WorkflowInputField[]
  quotaPerMinute: number
  timeoutMs: number
  retry: { maxAttempts: number; backoffMs: number }
  /** Emit a local notification when a run completes (always true for notification actions). */
  notifyOnComplete: boolean
}

const RESTRICTED_GRANTS = new Set(
  GRANT_CATALOGUE_V1.filter((entry) => entry.sensitivity === 'restricted').map(
    (entry) => entry.key,
  ),
)

export function validateWorkflowBinding(binding: WorkflowBinding): void {
  const fail = (message: string): never => {
    throw new WorkflowError('workflow.binding_invalid', message, 422)
  }
  if (!PLUGIN_KEY_PATTERN.test(binding.plugin))
    fail(`workflow binding ${binding.id}: plugin key "${binding.plugin}" is not a valid plugin key`)
  if (!BINDING_ID_PATTERN.test(binding.id))
    fail(`workflow binding id "${binding.id}" is not a plugin-qualified namespaced id`)
  if (pluginOfBinding(binding.id) !== binding.plugin)
    fail(
      `workflow binding ${binding.id}: the id's plugin prefix does not match its declared plugin "${binding.plugin}"`,
    )
  if (binding.trigger.kind === 'event' && !EVENT_TYPE_PATTERN.test(binding.trigger.event))
    fail(
      `workflow binding ${binding.id}: trigger event "${binding.trigger.event}" is not namespaced`,
    )
  if (binding.trigger.kind === 'schedule' && !validateCronExpression(binding.trigger.cron))
    fail(`workflow binding ${binding.id}: invalid cron expression "${binding.trigger.cron}"`)
  if (binding.action.kind === 'tool' && !EVENT_TYPE_PATTERN.test(binding.action.tool))
    fail(`workflow binding ${binding.id}: tool name "${binding.action.tool}" is not namespaced`)
  if (binding.action.kind === 'command' && !LOCAL_NAME_PATTERN.test(binding.action.command))
    fail(
      `workflow binding ${binding.id}: command id "${binding.action.command}" is not a valid plugin-local name`,
    )
  for (const grant of binding.grants)
    if (!LOCAL_NAME_PATTERN.test(grant) || !grant.includes('.'))
      fail(`workflow binding ${binding.id}: grant "${grant}" is not a well-formed grant key`)
  if (!Number.isSafeInteger(binding.quotaPerMinute) || binding.quotaPerMinute < 1)
    fail(`workflow binding ${binding.id}: quotaPerMinute must be a positive integer`)
  if (!Number.isSafeInteger(binding.timeoutMs) || binding.timeoutMs < 1)
    fail(`workflow binding ${binding.id}: timeoutMs must be a positive integer`)
  if (!Number.isSafeInteger(binding.retry.maxAttempts) || binding.retry.maxAttempts < 1)
    fail(`workflow binding ${binding.id}: retry.maxAttempts must be a positive integer`)
  if (!Number.isSafeInteger(binding.retry.backoffMs) || binding.retry.backoffMs < 0)
    fail(`workflow binding ${binding.id}: retry.backoffMs must be a non-negative integer`)
  const fieldNames = new Set<string>()
  for (const field of binding.inputFields) {
    if (!FIELD_NAME_PATTERN.test(field.name))
      fail(`workflow binding ${binding.id}: input field "${field.name}" is not a valid field name`)
    if (fieldNames.has(field.name))
      fail(`workflow binding ${binding.id}: duplicate input field "${field.name}"`)
    fieldNames.add(field.name)
  }
}

const bindingRegistry = new Map<string, WorkflowBinding>()

/**
 * Register a code-authored binding. Identical re-registration is a
 * no-op; a different binding under an existing ID is a conflict and
 * never a silent pick (the A01 duplicate rule).
 */
export function registerWorkflowBinding(binding: WorkflowBinding): void {
  validateWorkflowBinding(binding)
  const existing = bindingRegistry.get(binding.id)
  if (existing) {
    if (canonicalJsonV1(existing) === canonicalJsonV1(binding)) return
    throw new WorkflowError(
      'workflow.binding_conflicting',
      `workflow binding ${binding.id} is already registered with a different definition (conflicting registration)`,
      409,
    )
  }
  bindingRegistry.set(binding.id, binding)
}

export function workflowBinding(id: string): WorkflowBinding | undefined {
  return bindingRegistry.get(id)
}

export function workflowBindings(): ReadonlyMap<string, WorkflowBinding> {
  return bindingRegistry
}

/* ------------------------------------------------------------------ */
/* Cron (standard 5-field, UTC)                                        */
/* ------------------------------------------------------------------ */

type CronField = { values: ReadonlySet<number>; restricted: boolean }

const CRON_RANGES: readonly [number, number][] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
]

function parseCronField(raw: string, [min, max]: [number, number]): CronField | null {
  const values = new Set<number>()
  for (const part of raw.split(',')) {
    const stepMatch = /^(.+?)(?:\/(\d+))?$/.exec(part)
    if (!stepMatch) return null
    const [, rangeRaw, stepRaw] = stepMatch
    const step = stepRaw ? Number(stepRaw) : 1
    if (!Number.isSafeInteger(step) || step < 1) return null
    let lo: number
    let hi: number
    if (rangeRaw === '*') {
      lo = min
      hi = max
    } else if (/^\d+$/.test(rangeRaw)) {
      lo = Number(rangeRaw)
      hi = stepRaw ? max : lo
    } else {
      const rangeMatch = /^(\d+)-(\d+)$/.exec(rangeRaw)
      if (!rangeMatch) return null
      lo = Number(rangeMatch[1])
      hi = Number(rangeMatch[2])
    }
    if (lo < min || hi > max || lo > hi) return null
    for (let value = lo; value <= hi; value += step) values.add(value)
  }
  if (!values.size) return null
  return { values, restricted: raw !== '*' }
}

function parseCron(expression: string): CronField[] | null {
  const parts = expression.trim().split(/\s+/)
  if (parts.length !== 5) return null
  const fields = parts.map((part, index) => parseCronField(part, CRON_RANGES[index]))
  if (fields.some((field) => field === null)) return null
  // Day-of-week: 7 is an alias for Sunday (0).
  const dow = fields[4]!
  if (dow.values.has(7)) {
    const normalized = new Set(dow.values)
    normalized.delete(7)
    normalized.add(0)
    fields[4] = { values: normalized, restricted: dow.restricted }
  }
  return fields as CronField[]
}

export function validateCronExpression(expression: string): boolean {
  return parseCron(expression) !== null
}

export function cronMatches(expression: string, date: Date): boolean {
  const fields = parseCron(expression)
  if (!fields) return false
  const [minute, hour, dom, month, dow] = fields
  return (
    minute.values.has(date.getUTCMinutes()) &&
    hour.values.has(date.getUTCHours()) &&
    dom.values.has(date.getUTCDate()) &&
    month.values.has(date.getUTCMonth() + 1) &&
    dow.values.has(date.getUTCDay())
  )
}

/** The first minute boundary strictly after `after` that matches, within a year. */
export function nextCronFire(expression: string, after: Date): Date | null {
  if (!parseCron(expression)) return null
  const cursor = new Date(after)
  cursor.setUTCSeconds(0, 0)
  cursor.setUTCMinutes(cursor.getUTCMinutes() + 1)
  const limit = 366 * 24 * 60
  for (let i = 0; i < limit; i++) {
    if (cronMatches(expression, cursor)) return new Date(cursor)
    cursor.setUTCMinutes(cursor.getUTCMinutes() + 1)
  }
  return null
}

/* ------------------------------------------------------------------ */
/* Input sanitization                                                  */
/* ------------------------------------------------------------------ */

const SENSITIVE_INPUT_KEY = /email|phone|address|name|cookie|authorization|password|secret|token/i

const assertNoSensitiveKeys = (value: unknown, path: string): void => {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoSensitiveKeys(item, `${path}[${index}]`))
    return
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (SENSITIVE_INPUT_KEY.test(key))
        throw new WorkflowError(
          'workflow.input_invalid',
          `workflow input field "${path}" may not carry sensitive key "${key}"`,
          422,
          [{ field: path, message: `sensitive key "${key}" is not accepted in workflow inputs` }],
        )
      assertNoSensitiveKeys(child, `${path}.${key}`)
    }
  }
}

/**
 * The sanitized-input rule: only fields the binding declares survive,
 * each type-checked against its declaration; undeclared fields are
 * stripped (and reported), never passed through. Wrong types, missing
 * required fields, oversize values and sensitive keys inside `json`
 * values are rejections, not silent edits.
 */
export function sanitizeWorkflowInput(
  binding: WorkflowBinding,
  raw: Record<string, unknown>,
): { input: Record<string, unknown>; stripped: string[] } {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const declared = new Map(binding.inputFields.map((field) => [field.name, field]))
  const stripped = Object.keys(source).filter((key) => !declared.has(key))
  const input: Record<string, unknown> = {}
  for (const field of binding.inputFields) {
    const value = source[field.name]
    if (value === undefined || value === null) {
      if (field.required)
        throw new WorkflowError(
          'workflow.input_invalid',
          `workflow input is missing required field "${field.name}"`,
          422,
          [{ field: field.name, message: 'required field is missing' }],
        )
      continue
    }
    if (field.type === 'text') {
      if (typeof value !== 'string')
        throw new WorkflowError(
          'workflow.input_invalid',
          `workflow input field "${field.name}" must be text`,
          422,
          [{ field: field.name, message: 'expected text' }],
        )
      const maxLength = field.maxLength ?? 2_000
      if (value.length > maxLength)
        throw new WorkflowError(
          'workflow.input_invalid',
          `workflow input field "${field.name}" exceeds ${maxLength} characters`,
          422,
          [{ field: field.name, message: `exceeds ${maxLength} characters` }],
        )
      input[field.name] = value
    } else if (field.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value))
        throw new WorkflowError(
          'workflow.input_invalid',
          `workflow input field "${field.name}" must be a number`,
          422,
          [{ field: field.name, message: 'expected a finite number' }],
        )
      input[field.name] = value
    } else if (field.type === 'boolean') {
      if (typeof value !== 'boolean')
        throw new WorkflowError(
          'workflow.input_invalid',
          `workflow input field "${field.name}" must be a boolean`,
          422,
          [{ field: field.name, message: 'expected a boolean' }],
        )
      input[field.name] = value
    } else {
      assertNoSensitiveKeys(value, field.name)
      input[field.name] = value
    }
  }
  if (byteLength(input) > MAX_WORKFLOW_INPUT_BYTES)
    throw new WorkflowError(
      'workflow.input_invalid',
      `workflow input exceeds ${MAX_WORKFLOW_INPUT_BYTES} bytes`,
      422,
    )
  return { input, stripped }
}

/* ------------------------------------------------------------------ */
/* Subscriptions and runs                                              */
/* ------------------------------------------------------------------ */

export type WorkflowApprovalState = 'not-required' | 'pending' | 'approved' | 'denied'

export type WorkflowSubscription = {
  id: string
  bindingId: string
  plugin: string
  siteId: string | null
  enabled: boolean
  /** The grants a recorded operator approval covers for this subscription. */
  approvedGrants: readonly string[]
  approval: WorkflowApprovalState
  /**
   * A08-fix-2 (B07 F-09): the actor who subscribed — the member or
   * operator in whose name this subscription's runs execute. A
   * workflow-dispatched tool or command runs under this recorded
   * actor, so a plugin's ownership checks see the person the
   * subscription belongs to. Subscriptions persisted before the
   * field existed carry `null`: runs then execute under the
   * synthetic `workflow:<subscription-id>` actor, and the
   * dispatcher records that plainly in the audit (see executeRun).
   */
  actorId: string | null
  config: Record<string, unknown>
  lastScheduledAt: string | null
  revision: number
  createdAt: string
  updatedAt: string
}

export type WorkflowRunStatus =
  | 'queued'
  | 'awaiting-approval'
  | 'running'
  | 'completed'
  | 'failed'
  | 'dead-letter'
  | 'cancelled'

export type WorkflowRun = {
  id: string
  subscriptionId: string
  bindingId: string
  plugin: string
  siteId: string | null
  triggerKind: 'event' | 'schedule' | 'manual'
  triggerEvent: string | null
  /** Sanitized at fire time; the raw trigger payload never reaches the store. */
  input: Record<string, unknown>
  idempotencyKey: string
  status: WorkflowRunStatus
  attempts: number
  /** 'committed' once the action's effect is durably recorded; replay never re-dispatches past it. */
  dispatchState: 'none' | 'committed'
  output: Record<string, unknown> | null
  toolCalls: readonly ToolCall[]
  /** Lifecycle generation + approved digest captured when the run queued (commit fence). */
  generation: number | null
  approvedDigest: string | null
  /** Binding grants covered at queue time; losing one before execution is a revocation. */
  grantsSnapshot: readonly string[]
  approvalStatus: WorkflowApprovalState
  approvalBy: string | null
  error: string | null
  errorCode: string | null
  activityEventId: string | null
  notificationId: string | null
  jobId: string | null
  nextAttemptAt: string | null
  cancelRequested: boolean
  replayCount: number
  createdAt: string
  updatedAt: string
}

export interface WorkflowSubscriptionStore {
  loadAll(): Promise<readonly WorkflowSubscription[]>
  loadById(id: string): Promise<WorkflowSubscription | null>
  save(subscription: WorkflowSubscription): Promise<WorkflowSubscription>
  remove(id: string): Promise<void>
  unavailableReason(): string | null
}

export interface WorkflowRunStore {
  loadAll(): Promise<readonly WorkflowRun[]>
  loadById(id: string): Promise<WorkflowRun | null>
  loadByIdempotencyKey(key: string): Promise<WorkflowRun | null>
  save(run: WorkflowRun): Promise<WorkflowRun>
  unavailableReason(): string | null
}

export class InMemoryWorkflowSubscriptionStore implements WorkflowSubscriptionStore {
  private readonly subscriptions = new Map<string, WorkflowSubscription>()
  async loadAll(): Promise<readonly WorkflowSubscription[]> {
    return [...this.subscriptions.values()].map((entry) => structuredClone(entry))
  }
  async loadById(id: string): Promise<WorkflowSubscription | null> {
    const found = this.subscriptions.get(id)
    return found ? structuredClone(found) : null
  }
  async save(subscription: WorkflowSubscription): Promise<WorkflowSubscription> {
    this.subscriptions.set(subscription.id, structuredClone(subscription))
    return structuredClone(subscription)
  }
  async remove(id: string): Promise<void> {
    this.subscriptions.delete(id)
  }
  unavailableReason(): string | null {
    return null
  }
}

export class InMemoryWorkflowRunStore implements WorkflowRunStore {
  private readonly runs = new Map<string, WorkflowRun>()
  async loadAll(): Promise<readonly WorkflowRun[]> {
    return [...this.runs.values()].map((entry) => structuredClone(entry))
  }
  async loadById(id: string): Promise<WorkflowRun | null> {
    const found = this.runs.get(id)
    return found ? structuredClone(found) : null
  }
  async loadByIdempotencyKey(key: string): Promise<WorkflowRun | null> {
    const found = [...this.runs.values()].find((entry) => entry.idempotencyKey === key)
    return found ? structuredClone(found) : null
  }
  async save(run: WorkflowRun): Promise<WorkflowRun> {
    this.runs.set(run.id, structuredClone(run))
    return structuredClone(run)
  }
  unavailableReason(): string | null {
    return null
  }
}

/* ------------------------------------------------------------------ */
/* Sinks and queue seams                                               */
/* ------------------------------------------------------------------ */

export type WorkflowNotificationRequest = {
  siteId: string
  runId: string
  bindingId: string
  plugin: string
  type: string
  recipientMemberId: string | null
  payload: Record<string, unknown>
}

export interface WorkflowNotificationSink {
  notify(
    request: WorkflowNotificationRequest,
  ): Promise<{ activityEventId: string; notificationId: string | null }>
}

export class InMemoryWorkflowNotificationSink implements WorkflowNotificationSink {
  readonly entries: (WorkflowNotificationRequest & {
    activityEventId: string
    notificationId: string | null
  })[] = []
  async notify(request: WorkflowNotificationRequest) {
    const activityEventId = `activity-${this.entries.length + 1}`
    const notificationId = request.recipientMemberId
      ? `notification-${this.entries.length + 1}`
      : null
    this.entries.push({ ...request, activityEventId, notificationId })
    return { activityEventId, notificationId }
  }
}

export type WorkflowAuditEntry = {
  action: string
  outcome: 'allowed' | 'denied' | 'failed'
  subject: Record<string, unknown>
  occurredAt: string
}

export interface WorkflowAuditSink {
  record(entry: WorkflowAuditEntry): Promise<void>
}

export class InMemoryWorkflowAuditSink implements WorkflowAuditSink {
  readonly entries: WorkflowAuditEntry[] = []
  async record(entry: WorkflowAuditEntry): Promise<void> {
    this.entries.push(structuredClone(entry))
  }
}

/** Enqueues the durable job that will execute a run; returns the job id when the queue provides one. */
export interface WorkflowJobQueue {
  enqueue(runId: string, options?: { delayMs?: number }): Promise<{ jobId: string | null }>
}

export class InMemoryWorkflowQueue implements WorkflowJobQueue {
  /** Every enqueue call, in order (assertion surface for tests). */
  readonly enqueued: string[] = []
  private pending: string[] = []
  async enqueue(runId: string): Promise<{ jobId: string | null }> {
    this.enqueued.push(runId)
    this.pending.push(runId)
    return { jobId: `job-${this.enqueued.length}` }
  }
  /** Returns and clears the pending run ids, as a worker drain would claim them. */
  drain(): string[] {
    const claimed = this.pending
    this.pending = []
    return claimed
  }
}

export type WorkflowRunView = {
  runId: string
  subscriptionId: string
  bindingId: string
  plugin: string
  siteId: string | null
  status: WorkflowRunStatus
  updatedAt: string
}

/**
 * The status bridge behind the authorized SSE stream: every persisted
 * run transition publishes a redacted view. The production sink writes
 * the existing `realtime-events` records the authorized stream route
 * already serves (with polling over the same records as fallback);
 * `listRuns` on the service is the API-level polling read.
 */
export interface WorkflowEventSink {
  publish(view: WorkflowRunView): Promise<void>
}

export class InMemoryWorkflowEventSink implements WorkflowEventSink {
  readonly views: WorkflowRunView[] = []
  async publish(view: WorkflowRunView): Promise<void> {
    this.views.push({ ...view })
  }
}

/** The A04 gateway seam: package command dispatch, approval intersection included. */
export interface WorkflowCommandDispatcher {
  invoke(request: {
    plugin: string
    action: string
    site: string
    actor: { id: string; grants: readonly string[] }
    body?: Record<string, unknown>
    key?: string
    requestId?: string
  }): Promise<InvokeResponseV1>
}

/* ------------------------------------------------------------------ */
/* The service                                                         */
/* ------------------------------------------------------------------ */

export type WorkflowServiceDeps = {
  lifecycle: { records(): readonly ExtensionRecord[] }
  bindings: () => ReadonlyMap<string, WorkflowBinding>
  subscriptions: WorkflowSubscriptionStore
  runs: WorkflowRunStore
  tools?: AgentToolRuntime
  commands?: WorkflowCommandDispatcher
  commandDescriptors?: () => ReadonlyMap<string, ExtensionDescriptorV1>
  notifications: WorkflowNotificationSink
  audit: WorkflowAuditSink
  queue: WorkflowJobQueue
  events?: WorkflowEventSink
  now?: () => Date
  createId?: () => string
}

const TERMINAL: readonly WorkflowRunStatus[] = ['completed', 'failed', 'dead-letter', 'cancelled']

const safeError = (error: unknown): string => {
  const value = redact(error instanceof Error ? error.message : String(error))
  return (typeof value === 'string' ? value : 'Workflow action failed.').slice(0, 500)
}

export class ExtensionWorkflowService {
  private readonly now: () => Date
  private readonly createId: () => string
  private readonly limiter: FixedWindowRateLimiter
  private readonly cancellations = new Map<string, AbortController>()

  constructor(private readonly deps: WorkflowServiceDeps) {
    this.now = deps.now ?? (() => new Date())
    this.createId = deps.createId ?? (() => randomUUID())
    this.limiter = new FixedWindowRateLimiter(() => this.now().getTime())
  }

  /* -- registry views ------------------------------------------------- */

  listBindings(): readonly { binding: WorkflowBinding; pluginState: string | null }[] {
    return [...this.deps.bindings().values()].map((binding) => ({
      binding,
      pluginState:
        this.deps.lifecycle.records().find((record) => record.manifest.key === binding.plugin)
          ?.state ?? null,
    }))
  }

  binding(id: string): WorkflowBinding | undefined {
    return this.deps.bindings().get(id)
  }

  /* -- subscriptions ---------------------------------------------------- */

  async listSubscriptions(
    filter: { siteId?: string | null } = {},
  ): Promise<readonly WorkflowSubscription[]> {
    const all = await this.deps.subscriptions.loadAll()
    // The Payload stores learn about an unregistered collection from
    // the first failed read, so availability is asserted after reads.
    this.assertStoresAvailable()
    return all.filter((entry) => filter.siteId === undefined || entry.siteId === filter.siteId)
  }

  async getSubscription(id: string): Promise<WorkflowSubscription | null> {
    const found = await this.deps.subscriptions.loadById(id)
    this.assertStoresAvailable()
    return found
  }

  async subscribe(input: {
    bindingId: string
    siteId?: string | null
    approvedGrants?: readonly string[]
    approveSensitive?: boolean
    config?: Record<string, unknown>
    actorId: string
  }): Promise<WorkflowSubscription> {
    // Probe first: the store marks itself unavailable on a failed
    // read, and a mutation must fail closed before it writes anything.
    await this.deps.subscriptions.loadAll()
    this.assertStoresAvailable()
    const binding = this.deps.bindings().get(input.bindingId)
    if (!binding)
      throw new WorkflowError(
        'workflow.binding_not_found',
        `Unknown workflow binding: ${input.bindingId}`,
        404,
      )
    const record = this.recordFor(binding.plugin)
    if (!record || record.state !== 'enabled')
      throw new WorkflowError(
        'workflow.plugin_not_enabled',
        `Extension ${binding.plugin} is not effectively enabled; workflows cannot be subscribed until it is.`,
        409,
      )
    const approvedGrants = [...new Set(input.approvedGrants ?? [])]
    const excess = approvedGrants.filter((grant) => !binding.grants.includes(grant))
    if (excess.length)
      throw new WorkflowError(
        'workflow.grants_exceed_binding',
        `Approved grants exceed the binding's declared grants: ${excess.join(', ')}`,
        422,
      )
    const sensitive = this.isSensitive(binding)
    const timestamp = this.now().toISOString()
    const subscription: WorkflowSubscription = {
      id: this.createId(),
      bindingId: binding.id,
      plugin: binding.plugin,
      siteId: input.siteId ?? null,
      enabled: true,
      approvedGrants,
      approval: sensitive ? (input.approveSensitive ? 'approved' : 'pending') : 'not-required',
      actorId: input.actorId && input.actorId.trim() ? input.actorId : null,
      config: input.config ?? {},
      lastScheduledAt: null,
      revision: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    }
    const saved = await this.deps.subscriptions.save(subscription)
    await this.audit('workflow.subscription.created', 'allowed', {
      subscriptionId: saved.id,
      bindingId: saved.bindingId,
      plugin: saved.plugin,
      siteId: saved.siteId,
      actorId: input.actorId,
      approval: saved.approval,
    })
    return saved
  }

  async approveSubscription(
    id: string,
    input: { by: string; grants?: readonly string[] },
  ): Promise<WorkflowSubscription> {
    this.assertStoresAvailable()
    const subscription = await this.deps.subscriptions.loadById(id)
    if (!subscription)
      throw new WorkflowError(
        'workflow.subscription_not_found',
        `Unknown workflow subscription: ${id}`,
        404,
      )
    const binding = this.deps.bindings().get(subscription.bindingId)
    if (!binding)
      throw new WorkflowError(
        'workflow.binding_not_found',
        `Unknown workflow binding: ${subscription.bindingId}`,
        404,
      )
    const approvedGrants = [...new Set([...subscription.approvedGrants, ...(input.grants ?? [])])]
    const excess = approvedGrants.filter((grant) => !binding.grants.includes(grant))
    if (excess.length)
      throw new WorkflowError(
        'workflow.grants_exceed_binding',
        `Approved grants exceed the binding's declared grants: ${excess.join(', ')}`,
        422,
      )
    const next: WorkflowSubscription = {
      ...subscription,
      approvedGrants,
      approval: this.isSensitive(binding) ? 'approved' : subscription.approval,
      revision: subscription.revision + 1,
      updatedAt: this.now().toISOString(),
    }
    const saved = await this.deps.subscriptions.save(next)
    await this.audit('workflow.subscription.approved', 'allowed', {
      subscriptionId: saved.id,
      bindingId: saved.bindingId,
      by: input.by,
    })
    // Release any runs parked on this subscription's approval/coverage.
    for (const run of await this.deps.runs.loadAll())
      if (run.subscriptionId === id && run.status === 'awaiting-approval')
        await this.deps.queue.enqueue(run.id)
    return saved
  }

  /**
   * Replace a subscription's approved grants (the operator-plane grant
   * management operation). Shrinking the set is how a grant is revoked
   * for one subscription: runs still queued lose their coverage and
   * cancel as revoked at execution; nothing already committed is
   * rewritten.
   */
  async setSubscriptionGrants(
    id: string,
    input: { by: string; grants: readonly string[] },
  ): Promise<WorkflowSubscription> {
    this.assertStoresAvailable()
    const subscription = await this.deps.subscriptions.loadById(id)
    if (!subscription)
      throw new WorkflowError(
        'workflow.subscription_not_found',
        `Unknown workflow subscription: ${id}`,
        404,
      )
    const binding = this.deps.bindings().get(subscription.bindingId)
    if (!binding)
      throw new WorkflowError(
        'workflow.binding_not_found',
        `Unknown workflow binding: ${subscription.bindingId}`,
        404,
      )
    const excess = input.grants.filter((grant) => !binding.grants.includes(grant))
    if (excess.length)
      throw new WorkflowError(
        'workflow.grants_exceed_binding',
        `Approved grants exceed the binding's declared grants: ${excess.join(', ')}`,
        422,
      )
    const saved = await this.deps.subscriptions.save({
      ...subscription,
      approvedGrants: [...new Set(input.grants)],
      revision: subscription.revision + 1,
      updatedAt: this.now().toISOString(),
    })
    await this.audit('workflow.subscription.grants_changed', 'allowed', {
      subscriptionId: id,
      bindingId: saved.bindingId,
      by: input.by,
      grants: saved.approvedGrants,
    })
    return saved
  }

  async setSubscriptionEnabled(id: string, enabled: boolean): Promise<WorkflowSubscription> {
    this.assertStoresAvailable()
    const subscription = await this.deps.subscriptions.loadById(id)
    if (!subscription)
      throw new WorkflowError(
        'workflow.subscription_not_found',
        `Unknown workflow subscription: ${id}`,
        404,
      )
    const saved = await this.deps.subscriptions.save({
      ...subscription,
      enabled,
      revision: subscription.revision + 1,
      updatedAt: this.now().toISOString(),
    })
    await this.audit(
      enabled ? 'workflow.subscription.enabled' : 'workflow.subscription.disabled',
      'allowed',
      { subscriptionId: id, bindingId: saved.bindingId },
    )
    return saved
  }

  async unsubscribe(id: string): Promise<void> {
    this.assertStoresAvailable()
    await this.deps.subscriptions.remove(id)
    await this.audit('workflow.subscription.removed', 'allowed', { subscriptionId: id })
  }

  /* -- firing ----------------------------------------------------------- */

  async fire(input: {
    subscriptionId: string
    input?: Record<string, unknown>
    idempotencyKey?: string
    actorId: string
  }): Promise<WorkflowRun> {
    const subscription = await this.deps.subscriptions.loadById(input.subscriptionId)
    this.assertStoresAvailable()
    if (!subscription)
      throw new WorkflowError(
        'workflow.subscription_not_found',
        `Unknown workflow subscription: ${input.subscriptionId}`,
        404,
      )
    const binding = this.deps.bindings().get(subscription.bindingId)
    if (!binding)
      throw new WorkflowError(
        'workflow.binding_not_found',
        `Unknown workflow binding: ${subscription.bindingId}`,
        404,
      )
    return this.createRun(subscription, binding, {
      triggerKind: 'manual',
      triggerEvent: null,
      input: input.input ?? {},
      idempotencyKey: input.idempotencyKey,
      actorId: input.actorId,
    })
  }

  async fireEvent(input: {
    event: string
    siteId: string | null
    input?: Record<string, unknown>
    idempotencyKey?: string
    actorId?: string
  }): Promise<readonly WorkflowRun[]> {
    this.assertStoresAvailable()
    const fired: WorkflowRun[] = []
    for (const subscription of await this.deps.subscriptions.loadAll()) {
      if (!subscription.enabled) continue
      if (subscription.siteId !== null && subscription.siteId !== input.siteId) continue
      const binding = this.deps.bindings().get(subscription.bindingId)
      if (!binding || binding.trigger.kind !== 'event' || binding.trigger.event !== input.event)
        continue
      fired.push(
        await this.createRun(subscription, binding, {
          triggerKind: 'event',
          triggerEvent: input.event,
          input: input.input ?? {},
          idempotencyKey: input.idempotencyKey
            ? `${input.idempotencyKey}:${subscription.id}`
            : undefined,
          actorId: input.actorId ?? 'event',
        }),
      )
    }
    return fired
  }

  /**
   * The dispatcher sweep behind the scheduled Payload task: fire every
   * schedule subscription whose next cron boundary has arrived (once
   * per interval — the fire time is the idempotency key), and requeue
   * runs whose retry time passed without a live job.
   */
  async dispatchDue(now: Date): Promise<{ fired: WorkflowRun[]; requeued: number }> {
    const fired: WorkflowRun[] = []
    const subscriptions = await this.deps.subscriptions.loadAll()
    this.assertStoresAvailable()
    for (const subscription of subscriptions) {
      if (!subscription.enabled) continue
      const binding = this.deps.bindings().get(subscription.bindingId)
      if (!binding || binding.trigger.kind !== 'schedule') continue
      const base = subscription.lastScheduledAt ?? subscription.createdAt
      const next = nextCronFire(binding.trigger.cron, new Date(base))
      if (!next || next.getTime() > now.getTime()) continue
      const run = await this.createRun(subscription, binding, {
        triggerKind: 'schedule',
        triggerEvent: null,
        input: {},
        idempotencyKey: `schedule:${subscription.id}:${next.toISOString()}`,
        actorId: 'schedule',
      })
      await this.deps.subscriptions.save({
        ...subscription,
        lastScheduledAt: next.toISOString(),
        revision: subscription.revision + 1,
        updatedAt: this.now().toISOString(),
      })
      fired.push(run)
    }
    let requeued = 0
    for (const run of await this.deps.runs.loadAll()) {
      if (run.status !== 'queued' || !run.nextAttemptAt) continue
      if (Date.parse(run.nextAttemptAt) > now.getTime()) continue
      await this.deps.queue.enqueue(run.id)
      requeued += 1
    }
    return { fired, requeued }
  }

  /* -- runs --------------------------------------------------------------- */

  async getRun(id: string): Promise<WorkflowRun | null> {
    const found = await this.deps.runs.loadById(id)
    this.assertStoresAvailable()
    return found
  }

  /** The polling-fallback read: run views changed since `since` (or all), newest last. */
  async listRuns(
    filter: {
      subscriptionId?: string
      bindingId?: string
      since?: string
    } = {},
  ): Promise<readonly WorkflowRun[]> {
    const all = await this.deps.runs.loadAll()
    this.assertStoresAvailable()
    return all
      .filter(
        (run) =>
          (filter.subscriptionId === undefined || run.subscriptionId === filter.subscriptionId) &&
          (filter.bindingId === undefined || run.bindingId === filter.bindingId) &&
          (filter.since === undefined || run.updatedAt > filter.since),
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  async approveRun(runId: string, input: { by: string }): Promise<WorkflowRun> {
    this.assertStoresAvailable()
    const run = await this.deps.runs.loadById(runId)
    if (!run)
      throw new WorkflowError('workflow.run_not_found', `Unknown workflow run: ${runId}`, 404)
    if (TERMINAL.includes(run.status))
      throw new WorkflowError(
        'workflow.run_terminal',
        `Workflow run ${runId} is already ${run.status}.`,
        409,
      )
    const next: WorkflowRun = {
      ...run,
      approvalStatus: 'approved',
      approvalBy: input.by,
      status: run.status === 'awaiting-approval' ? 'queued' : run.status,
      updatedAt: this.now().toISOString(),
    }
    const saved = await this.deps.runs.save(next)
    await this.audit('workflow.run.approved', 'allowed', {
      runId,
      bindingId: run.bindingId,
      by: input.by,
    })
    await this.deps.queue.enqueue(runId)
    await this.publish(saved)
    return saved
  }

  async cancelRun(runId: string, input: { by: string }): Promise<WorkflowRun> {
    this.assertStoresAvailable()
    const run = await this.deps.runs.loadById(runId)
    if (!run)
      throw new WorkflowError('workflow.run_not_found', `Unknown workflow run: ${runId}`, 404)
    if (TERMINAL.includes(run.status))
      throw new WorkflowError(
        'workflow.run_terminal',
        `Workflow run ${runId} is already ${run.status}.`,
        409,
      )
    if (run.status === 'running') {
      // Mid-execution: flag it durably and abort this process's
      // in-flight dispatch; the commit fence discards the result.
      const flagged = await this.deps.runs.save({
        ...run,
        cancelRequested: true,
        updatedAt: this.now().toISOString(),
      })
      this.cancellations.get(runId)?.abort()
      await this.audit('workflow.run.cancel_requested', 'allowed', {
        runId,
        bindingId: run.bindingId,
        by: input.by,
      })
      return flagged
    }
    const saved = await this.deps.runs.save({
      ...run,
      status: 'cancelled',
      errorCode: 'workflow.cancelled',
      error: 'Workflow run cancelled by an operator.',
      updatedAt: this.now().toISOString(),
    })
    await this.audit('workflow.run.cancelled', 'allowed', {
      runId,
      bindingId: run.bindingId,
      by: input.by,
    })
    await this.publish(saved)
    return saved
  }

  async replayRun(runId: string): Promise<WorkflowRun> {
    this.assertStoresAvailable()
    const run = await this.deps.runs.loadById(runId)
    if (!run)
      throw new WorkflowError('workflow.run_not_found', `Unknown workflow run: ${runId}`, 404)
    if (!TERMINAL.includes(run.status)) return run
    const saved = await this.deps.runs.save({
      ...run,
      status: 'queued',
      nextAttemptAt: null,
      cancelRequested: false,
      replayCount: run.replayCount + 1,
      updatedAt: this.now().toISOString(),
    })
    await this.audit('workflow.run.replayed', 'allowed', {
      runId,
      bindingId: run.bindingId,
      replayCount: saved.replayCount,
    })
    await this.deps.queue.enqueue(runId)
    await this.publish(saved)
    return saved
  }

  /* -- execution ------------------------------------------------------------ */

  /**
   * Execute one queued run. This is the single entry point behind the
   * `extension-workflow-run` Payload task; it is idempotent by
   * construction — terminal runs return as-is, and a run whose action
   * already committed re-enters after the dispatch step.
   */
  async executeRun(runId: string): Promise<WorkflowRun> {
    const loaded = await this.deps.runs.loadById(runId)
    this.assertStoresAvailable()
    if (!loaded)
      throw new WorkflowError('workflow.run_not_found', `Unknown workflow run: ${runId}`, 404)
    let run: WorkflowRun = loaded
    if (TERMINAL.includes(run.status)) return run
    // A parked ('awaiting-approval') run re-enters here and is simply
    // revalidated: if the approval or grant coverage that parked it
    // has since been recorded, it proceeds; if not, it parks again
    // without consuming an attempt.

    const subscription = await this.deps.subscriptions.loadById(run.subscriptionId)
    if (!subscription)
      return this.deadLetter(
        run,
        'workflow.subscription_missing',
        'The subscription no longer exists.',
      )
    const binding = this.deps.bindings().get(run.bindingId)
    if (!binding)
      return this.deadLetter(
        run,
        'workflow.binding_missing',
        'The binding is no longer registered.',
      )
    if (run.cancelRequested || run.status === 'cancelled')
      return this.cancel(
        run,
        'workflow.cancelled',
        'Workflow run cancelled by an operator.',
        'allowed',
      )
    if (!subscription.enabled)
      return this.cancel(
        run,
        'workflow.subscription_disabled',
        'The subscription is disabled.',
        'denied',
      )

    const record = this.recordFor(binding.plugin)
    if (!record || record.state !== 'enabled')
      return this.cancel(
        run,
        'workflow.plugin_not_enabled',
        `Extension ${binding.plugin} is not effectively enabled.`,
        'denied',
      )

    const coverage = this.coverage(binding, subscription, record)
    if (coverage.missing.length) {
      // Covered when the run queued, gone now: a revocation landed
      // while the run waited. Never dispatched, never will be under
      // this approval — cancel it and say so.
      const revoked = coverage.missing.filter((grant) => run.grantsSnapshot.includes(grant))
      if (revoked.length)
        return this.cancel(
          run,
          'workflow.grant_revoked',
          `Grant(s) revoked while the run was queued: ${revoked.join(', ')}`,
          'denied',
        )
      run = await this.park(run, binding)
      return run
    }
    if (this.isSensitive(binding) && !this.approvalSatisfied(run, subscription)) {
      run = await this.park(run, binding)
      return run
    }

    // Commit-fence anchors: captured after revalidation, re-read
    // after dispatch. Any movement discards the result.
    const generationAtDispatch = record.generation
    const digestAtDispatch = record.approvedDigest

    run = await this.deps.runs.save({
      ...run,
      status: 'running',
      attempts: run.attempts + 1,
      nextAttemptAt: null,
      updatedAt: this.now().toISOString(),
    })
    await this.publish(run)

    if (run.dispatchState !== 'committed') {
      // A08-fix-2: when the run is about to execute under the
      // synthetic fallback actor (the subscription has no recorded
      // actor), the audit says so plainly — which identity ran is a
      // fact of the run's record, not an inference from its outcome.
      const executionActor = this.executionActor(subscription)
      if (!executionActor.recorded)
        await this.audit('workflow.run.synthetic_actor', 'allowed', {
          runId: run.id,
          bindingId: binding.id,
          subscriptionId: subscription.id,
          actorId: executionActor.id,
          reason:
            'subscription has no recorded actor; the run executes under the synthetic workflow actor',
        })
      const outcome = await this.dispatch(run, binding, subscription)
      run = outcome.run
      if (outcome.kind === 'parked') return run
      if (outcome.kind === 'terminal') return run
      if (outcome.kind === 'retry')
        return this.failRetryable(run, binding, outcome.code, outcome.message)
      if (outcome.kind === 'dead-letter') return this.deadLetter(run, outcome.code, outcome.message)
      // 'committed': fall through to the fence + notification leg.
    }

    // Commit fence: the record the run dispatched under must still be
    // the current truth, and no cancellation may have landed.
    const freshRun = await this.deps.runs.loadById(run.id)
    const freshRecord = this.recordFor(binding.plugin)
    const freshSubscription = await this.deps.subscriptions.loadById(run.subscriptionId)
    if (
      (freshRun && freshRun.cancelRequested) ||
      !freshSubscription?.enabled ||
      !freshRecord ||
      freshRecord.state !== 'enabled' ||
      freshRecord.generation !== generationAtDispatch ||
      freshRecord.approvedDigest !== digestAtDispatch
    ) {
      return this.cancel(
        { ...run, output: null },
        'workflow.superseded',
        'The extension record changed while the action ran; the result was discarded and nothing was committed.',
        'denied',
      )
    }

    // Local notification leg — itself journaled on the run, so a
    // replay that re-enters here never notifies twice.
    const shouldNotify = binding.notifyOnComplete || binding.action.kind === 'notification'
    if (shouldNotify && !run.activityEventId) {
      if (run.siteId) {
        try {
          const recipient = run.input.recipientMemberId
          const result = await this.deps.notifications.notify({
            siteId: run.siteId,
            runId: run.id,
            bindingId: binding.id,
            plugin: binding.plugin,
            type: WORKFLOW_NOTIFICATION_TYPE,
            recipientMemberId: typeof recipient === 'string' ? recipient : null,
            payload: { bindingId: binding.id, plugin: binding.plugin, status: 'completed' },
          })
          run = await this.deps.runs.save({
            ...run,
            activityEventId: result.activityEventId,
            notificationId: result.notificationId,
            updatedAt: this.now().toISOString(),
          })
        } catch (error) {
          return this.failRetryable(run, binding, 'workflow.notification_failed', safeError(error))
        }
      } else {
        run = {
          ...run,
          output: { ...(run.output ?? {}), notificationSkipped: 'no-site' },
        }
      }
    }

    const completed = await this.deps.runs.save({
      ...run,
      status: 'completed',
      error: null,
      errorCode: null,
      updatedAt: this.now().toISOString(),
    })
    await this.audit('workflow.run.completed', 'allowed', {
      runId: run.id,
      bindingId: binding.id,
      plugin: binding.plugin,
      siteId: run.siteId,
      attempts: completed.attempts,
    })
    await this.publish(completed)
    return completed
  }

  /* -- internals -------------------------------------------------------------- */

  private recordFor(plugin: string): ExtensionRecord | undefined {
    return this.deps.lifecycle.records().find((record) => record.manifest.key === plugin)
  }

  private isSensitive(binding: WorkflowBinding): boolean {
    if (binding.sensitive) return true
    if (binding.grants.some((grant) => RESTRICTED_GRANTS.has(grant))) return true
    if (binding.action.kind === 'tool' && this.deps.tools) {
      return this.deps.tools.toolManifest(binding.action.tool)?.approval === 'always'
    }
    if (binding.action.kind === 'command' && this.deps.commandDescriptors) {
      const descriptor = this.deps.commandDescriptors().get(binding.plugin)
      const command = descriptor?.commands.find(
        (entry) => entry.id === (binding.action as { command: string }).command,
      )
      return command?.privileged === true
    }
    return false
  }

  private approvalSatisfied(run: WorkflowRun, subscription: WorkflowSubscription): boolean {
    return run.approvalStatus === 'approved' || subscription.approval === 'approved'
  }

  /**
   * A08-fix-2 (B07 F-09): the actor a dispatched action executes as.
   * The subscription's recorded actor — the member/operator who
   * subscribed — is the execution identity, so plugin-side ownership
   * checks (a member's own reservation, their own records) see the
   * person the subscription belongs to. A subscription with no
   * recorded actor (persisted before the field existed) falls back
   * to the synthetic `workflow:<subscription-id>` actor; that actor
   * owns nothing in any plugin, and executeRun records the fallback
   * in the audit so the record says plainly which identity ran.
   */
  private executionActor(subscription: WorkflowSubscription): { id: string; recorded: boolean } {
    return subscription.actorId
      ? { id: subscription.actorId, recorded: true }
      : { id: `workflow:${subscription.id}`, recorded: false }
  }

  /** Binding grants currently covered: subscription approval ∩ (catalogue ⇒ lifecycle grant). */
  private coverage(
    binding: WorkflowBinding,
    subscription: WorkflowSubscription,
    record: ExtensionRecord,
  ): { covered: string[]; missing: string[] } {
    const covered: string[] = []
    const missing: string[] = []
    for (const grant of binding.grants) {
      const approved = subscription.approvedGrants.includes(grant)
      const granted = !isCatalogueGrantV1(grant) || record.grantedPermissions.includes(grant)
      if (approved && granted) covered.push(grant)
      else missing.push(grant)
    }
    return { covered, missing }
  }

  private async createRun(
    subscription: WorkflowSubscription,
    binding: WorkflowBinding,
    input: {
      triggerKind: WorkflowRun['triggerKind']
      triggerEvent: string | null
      input: Record<string, unknown>
      idempotencyKey?: string
      actorId: string
    },
  ): Promise<WorkflowRun> {
    const key = input.idempotencyKey ?? `run:${this.createId()}`
    const existing = await this.deps.runs.loadByIdempotencyKey(key)
    if (existing) return existing
    const { input: sanitized } = sanitizeWorkflowInput(binding, input.input)
    const scope = `workflow:${binding.id}:${subscription.siteId ?? ''}`
    if (!this.limiter.consume(scope, binding.quotaPerMinute, 60_000))
      throw new WorkflowError(
        'workflow.quota_exceeded',
        `Workflow binding ${binding.id} exceeded its quota of ${binding.quotaPerMinute} runs per minute for this site.`,
        429,
      )
    const record = this.recordFor(binding.plugin)
    const timestamp = this.now().toISOString()
    const run: WorkflowRun = {
      id: this.createId(),
      subscriptionId: subscription.id,
      bindingId: binding.id,
      plugin: binding.plugin,
      siteId: subscription.siteId,
      triggerKind: input.triggerKind,
      triggerEvent: input.triggerEvent,
      input: sanitized,
      idempotencyKey: key,
      status: 'queued',
      attempts: 0,
      dispatchState: 'none',
      output: null,
      toolCalls: [],
      generation: record?.generation ?? null,
      approvedDigest: record?.approvedDigest ?? null,
      grantsSnapshot: record
        ? this.coverage(binding, subscription, record).covered
        : [...subscription.approvedGrants],
      approvalStatus: this.isSensitive(binding) ? 'pending' : 'not-required',
      approvalBy: null,
      error: null,
      errorCode: null,
      activityEventId: null,
      notificationId: null,
      jobId: null,
      nextAttemptAt: null,
      cancelRequested: false,
      replayCount: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
    }
    const saved = await this.deps.runs.save(run)
    const { jobId } = await this.deps.queue
      .enqueue(saved.id)
      .catch(() => ({ jobId: null as string | null }))
    const withJob = jobId ? await this.deps.runs.save({ ...saved, jobId }) : saved
    await this.audit('workflow.run.queued', 'allowed', {
      runId: saved.id,
      bindingId: binding.id,
      plugin: binding.plugin,
      siteId: saved.siteId,
      triggerKind: input.triggerKind,
      actorId: input.actorId,
    })
    await this.publish(withJob)
    return withJob
  }

  private async dispatch(
    run: WorkflowRun,
    binding: WorkflowBinding,
    subscription: WorkflowSubscription,
  ): Promise<
    | { kind: 'committed'; run: WorkflowRun }
    | { kind: 'parked'; run: WorkflowRun }
    | { kind: 'retry'; run: WorkflowRun; code: string; message: string }
    | { kind: 'dead-letter'; run: WorkflowRun; code: string; message: string }
    | { kind: 'terminal'; run: WorkflowRun }
  > {
    if (binding.action.kind === 'notification') {
      const committed = await this.deps.runs.save({
        ...run,
        dispatchState: 'committed',
        output: run.output ?? {},
        updatedAt: this.now().toISOString(),
      })
      return { kind: 'committed', run: committed }
    }
    if (binding.action.kind === 'tool') return this.dispatchTool(run, binding, subscription)
    return this.dispatchCommand(run, binding, subscription)
  }

  private async dispatchTool(
    run: WorkflowRun,
    binding: WorkflowBinding,
    subscription: WorkflowSubscription,
  ): Promise<
    | { kind: 'committed'; run: WorkflowRun }
    | { kind: 'parked'; run: WorkflowRun }
    | { kind: 'retry'; run: WorkflowRun; code: string; message: string }
    | { kind: 'dead-letter'; run: WorkflowRun; code: string; message: string }
    | { kind: 'terminal'; run: WorkflowRun }
  > {
    const tools = this.deps.tools
    if (!tools || binding.action.kind !== 'tool')
      return {
        kind: 'dead-letter',
        run,
        code: 'workflow.dispatcher_unavailable',
        message: 'No tool dispatcher is wired for this deployment.',
      }
    const controller = new AbortController()
    this.cancellations.set(run.id, controller)
    const timer = setTimeout(() => controller.abort(), binding.timeoutMs)
    try {
      const agentRun: AgentRun = {
        id: run.id,
        agentId: `workflow:${binding.id}`,
        status: 'running',
        toolCalls: [...run.toolCalls],
      }
      const result = await tools.invoke(
        agentRun,
        binding.action.tool,
        run.input,
        [...binding.grants],
        {
          idempotencyKey: run.idempotencyKey,
          signal: controller.signal,
          approved: this.approvalSatisfied(run, subscription),
          // A08-fix: host-resolved context for package tool proxies —
          // plugin, site and actor come from the run and subscription,
          // never from the run's input body. A08-fix-2 (F-09): the
          // actor is the subscription's recorded actor (the member /
          // operator who subscribed), so plugin ownership checks see
          // that person; only a subscription with no recorded actor
          // falls back to the synthetic workflow actor.
          context: {
            plugin: binding.plugin,
            site: run.siteId ?? '',
            actor: {
              id: this.executionActor(subscription).id,
              grants: [...binding.grants],
            },
            action: binding.action.tool,
            requestId: run.id,
          },
        },
      )
      const withCalls: WorkflowRun = {
        ...run,
        toolCalls: result.run.toolCalls,
        updatedAt: this.now().toISOString(),
      }
      const call = result.run.toolCalls.at(-1)
      if (result.run.status === 'awaiting-approval') {
        const parked = await this.deps.runs.save({
          ...withCalls,
          status: 'awaiting-approval',
          approvalStatus: 'pending',
        })
        await this.audit('workflow.run.awaiting_approval', 'denied', {
          runId: run.id,
          bindingId: binding.id,
          tool: binding.action.tool,
        })
        await this.publish(parked)
        return { kind: 'parked', run: parked }
      }
      if (result.run.status === 'completed') {
        // A08-fix-2 (B07 F-09): the tool executed, but its result may
        // be a plugin denial ({status:'forbidden', ...}) — the
        // plugin refused the operation and committed nothing. The
        // run records the denial as its outcome: failed, the
        // plugin's status and code preserved, the denial payload
        // kept as the output, dispatchState untouched. 'completed'
        // is reserved for actions that actually committed.
        const denial = protocolDenialFromResultV1(call?.output)
        if (denial) {
          const failed = await this.deps.runs.save({
            ...withCalls,
            status: 'failed',
            errorCode: denial.code,
            error: `The plugin denied the tool call (${denial.status}); the denial is the run's outcome and nothing was committed.`,
            output: call?.output ?? {},
            updatedAt: this.now().toISOString(),
          })
          await this.audit('workflow.run.failed', 'denied', {
            runId: run.id,
            bindingId: binding.id,
            tool: binding.action.tool,
            errorCode: denial.code,
            pluginStatus: denial.status,
          })
          await this.publish(failed)
          return { kind: 'terminal', run: failed }
        }
        const committed = await this.deps.runs.save({
          ...withCalls,
          dispatchState: 'committed',
          output: call?.output ?? {},
        })
        return { kind: 'committed', run: committed }
      }
      if (result.run.status === 'cancelled') {
        const fresh = await this.deps.runs.loadById(run.id)
        if (fresh?.cancelRequested)
          return {
            kind: 'terminal',
            run: await this.cancel(
              withCalls,
              'workflow.cancelled',
              'Workflow run cancelled by an operator.',
              'allowed',
            ),
          }
        return {
          kind: 'dead-letter',
          run: withCalls,
          code: 'workflow.outcome_unknown',
          message:
            'The tool call was cut off by the workflow deadline; its outcome is unknown and it was not retried.',
        }
      }
      if (result.run.status === 'denied') {
        if (call?.status === 'rate-limited')
          return {
            kind: 'retry',
            run: withCalls,
            code: 'workflow.rate_limited',
            message: 'The tool dispatcher rate-limited the call.',
          }
        const failed = await this.deps.runs.save({
          ...withCalls,
          status: 'failed',
          errorCode: 'workflow.action_denied',
          error: 'The tool dispatcher denied the call (permission, idempotency or declaration).',
          updatedAt: this.now().toISOString(),
        })
        await this.audit('workflow.run.failed', 'denied', {
          runId: run.id,
          bindingId: binding.id,
          errorCode: 'workflow.action_denied',
        })
        await this.publish(failed)
        return { kind: 'terminal', run: failed }
      }
      // run.status === 'failed'
      if (call?.status === 'timed-out' || call?.outcomeUnknown)
        return {
          kind: 'dead-letter',
          run: withCalls,
          code: 'workflow.outcome_unknown',
          message: 'The tool call timed out; its outcome is unknown and it was not retried.',
        }
      return {
        kind: 'retry',
        run: withCalls,
        code: 'workflow.action_failed',
        message: 'The tool call failed.',
      }
    } finally {
      clearTimeout(timer)
      this.cancellations.delete(run.id)
    }
  }

  private async dispatchCommand(
    run: WorkflowRun,
    binding: WorkflowBinding,
    subscription: WorkflowSubscription,
  ): Promise<
    | { kind: 'committed'; run: WorkflowRun }
    | { kind: 'parked'; run: WorkflowRun }
    | { kind: 'retry'; run: WorkflowRun; code: string; message: string }
    | { kind: 'dead-letter'; run: WorkflowRun; code: string; message: string }
    | { kind: 'terminal'; run: WorkflowRun }
  > {
    const gateway = this.deps.commands
    if (!gateway || binding.action.kind !== 'command')
      return {
        kind: 'dead-letter',
        run,
        code: 'workflow.dispatcher_unavailable',
        message: 'No command gateway is wired for this deployment.',
      }
    const result = await executeWithTimeout(
      () =>
        gateway.invoke({
          plugin: binding.plugin,
          action: binding.action.kind === 'command' ? binding.action.command : '',
          site: run.siteId ?? '',
          // A08-fix-2 (F-09): the subscription's recorded actor, as
          // in dispatchTool — never the synthetic workflow actor
          // when a real subscriber is on record.
          actor: {
            id: this.executionActor(subscription).id,
            grants: [...binding.grants],
          },
          body: run.input,
          key: run.idempotencyKey,
          requestId: run.id,
        }),
      binding.timeoutMs,
    )
    if (result.status === 'timed-out' || result.status === 'cancelled')
      return {
        kind: 'dead-letter',
        run,
        code: 'workflow.outcome_unknown',
        message:
          'The command dispatch exceeded the workflow deadline; the gateway journal resolves the true outcome on replay, so the call was not retried blindly.',
      }
    if (result.status === 'failed')
      return { kind: 'retry', run, code: 'workflow.action_failed', message: result.error }
    const response = result.value
    if (response.status === 'accepted') {
      // A08-fix-2 (B07 F-09): as in dispatchTool — an accepted
      // envelope whose result is a plugin denial committed nothing.
      // The run records the denial (failed, plugin status and code
      // preserved, full response kept as output), never a commit.
      const denial = protocolDenialFromResultV1(
        (response as unknown as Record<string, unknown>).result,
      )
      if (denial) {
        const failed = await this.deps.runs.save({
          ...run,
          status: 'failed',
          errorCode: denial.code,
          error: `The plugin denied the command (${denial.status}); the denial is the run's outcome and nothing was committed.`,
          output: { ...(response as unknown as Record<string, unknown>) },
          updatedAt: this.now().toISOString(),
        })
        await this.audit('workflow.run.failed', 'denied', {
          runId: run.id,
          bindingId: binding.id,
          errorCode: denial.code,
          pluginStatus: denial.status,
        })
        await this.publish(failed)
        return { kind: 'terminal', run: failed }
      }
      const committed = await this.deps.runs.save({
        ...run,
        dispatchState: 'committed',
        output: { ...(response as unknown as Record<string, unknown>) },
        updatedAt: this.now().toISOString(),
      })
      return { kind: 'committed', run: committed }
    }
    const responseCode = typeof response.code === 'string' ? response.code : null
    if (response.status === 'unavailable' || response.status === 'retry_later')
      return {
        kind: 'retry',
        run,
        code: responseCode ?? 'protocol.unavailable',
        message: `The package gateway reported ${response.status}.`,
      }
    const failed = await this.deps.runs.save({
      ...run,
      status: 'failed',
      errorCode: responseCode ?? 'protocol.invalid',
      error: `The package gateway rejected the command (${response.status}).`,
      updatedAt: this.now().toISOString(),
    })
    await this.audit('workflow.run.failed', 'denied', {
      runId: run.id,
      bindingId: binding.id,
      errorCode: failed.errorCode,
    })
    await this.publish(failed)
    return { kind: 'terminal', run: failed }
  }

  private async park(run: WorkflowRun, binding: WorkflowBinding): Promise<WorkflowRun> {
    if (run.status === 'awaiting-approval') return run
    const parked = await this.deps.runs.save({
      ...run,
      status: 'awaiting-approval',
      approvalStatus: run.approvalStatus === 'approved' ? 'approved' : 'pending',
      updatedAt: this.now().toISOString(),
    })
    await this.audit('workflow.run.awaiting_approval', 'denied', {
      runId: run.id,
      bindingId: binding.id,
    })
    await this.publish(parked)
    return parked
  }

  private async cancel(
    run: WorkflowRun,
    code: string,
    message: string,
    outcome: 'allowed' | 'denied',
  ): Promise<WorkflowRun> {
    const saved = await this.deps.runs.save({
      ...run,
      status: 'cancelled',
      errorCode: code,
      error: message,
      updatedAt: this.now().toISOString(),
    })
    await this.audit('workflow.run.cancelled', outcome, {
      runId: run.id,
      bindingId: run.bindingId,
      errorCode: code,
    })
    await this.publish(saved)
    return saved
  }

  private async failRetryable(
    run: WorkflowRun,
    binding: WorkflowBinding,
    code: string,
    message: string,
  ): Promise<WorkflowRun> {
    if (run.attempts >= binding.retry.maxAttempts) return this.deadLetter(run, code, message)
    const delayMs = binding.retry.backoffMs * 2 ** (run.attempts - 1)
    const saved = await this.deps.runs.save({
      ...run,
      status: 'queued',
      errorCode: code,
      error: message,
      nextAttemptAt: new Date(this.now().getTime() + delayMs).toISOString(),
      updatedAt: this.now().toISOString(),
    })
    await this.audit('workflow.run.retry_scheduled', 'failed', {
      runId: run.id,
      bindingId: binding.id,
      errorCode: code,
      attempts: run.attempts,
    })
    await this.deps.queue.enqueue(run.id, { delayMs }).catch(() => ({ jobId: null }))
    await this.publish(saved)
    return saved
  }

  private async deadLetter(run: WorkflowRun, code: string, message: string): Promise<WorkflowRun> {
    const saved = await this.deps.runs.save({
      ...run,
      status: 'dead-letter',
      errorCode: code,
      error: message,
      updatedAt: this.now().toISOString(),
    })
    await this.audit('workflow.run.dead_lettered', 'failed', {
      runId: run.id,
      bindingId: run.bindingId,
      errorCode: code,
      attempts: run.attempts,
    })
    await this.publish(saved)
    return saved
  }

  private async audit(
    action: string,
    outcome: WorkflowAuditEntry['outcome'],
    subject: Record<string, unknown>,
  ): Promise<void> {
    await this.deps.audit
      .record({ action, outcome, subject, occurredAt: this.now().toISOString() })
      .catch(() => undefined)
  }

  private async publish(run: WorkflowRun): Promise<void> {
    if (!this.deps.events) return
    await this.deps.events
      .publish({
        runId: run.id,
        subscriptionId: run.subscriptionId,
        bindingId: run.bindingId,
        plugin: run.plugin,
        siteId: run.siteId,
        status: run.status,
        updatedAt: run.updatedAt,
      })
      .catch(() => undefined)
  }

  private assertStoresAvailable(): void {
    const reason = this.deps.subscriptions.unavailableReason() ?? this.deps.runs.unavailableReason()
    if (reason)
      throw new WorkflowError(
        'workflow.store_unavailable',
        `Workflow store unavailable: ${reason}`,
        503,
      )
  }
}
