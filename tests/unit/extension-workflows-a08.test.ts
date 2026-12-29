/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A08: open workflows and jobs.
//
// Written failing-first: namespaced bindings over the existing
// registries (lifecycle, AgentToolRuntime, package gateway), scoped
// grants with approval for sensitive tools, sanitized inputs, quotas,
// timeout / retry / dead letters, cancellation, redacted audit,
// persisted subscriptions, and the trigger → job → action → local
// notification chain with no second side effect on replay, revoke or
// disable.
import { describe, expect, it } from 'vitest'

import { AgentToolRuntime, type RegisteredTool } from '../../src/modules/extensions/agent-runtime'
import {
  GRANT_CATALOGUE_V1,
  type ExtensionDescriptorV1,
} from '../../src/modules/extensions/contract-v1'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import {
  ExtensionLifecycleService,
  InMemoryExtensionRecordStore,
} from '../../src/modules/extensions/lifecycle'
import {
  ExtensionWorkflowService,
  InMemoryWorkflowAuditSink,
  InMemoryWorkflowEventSink,
  InMemoryWorkflowNotificationSink,
  InMemoryWorkflowQueue,
  InMemoryWorkflowRunStore,
  InMemoryWorkflowSubscriptionStore,
  WorkflowError,
  cronMatches,
  nextCronFire,
  registerWorkflowBinding,
  sanitizeWorkflowInput,
  validateCronExpression,
  workflowBinding,
  type WorkflowBinding,
  type WorkflowCommandDispatcher,
} from '../../src/modules/extensions/workflows'

const PLUGIN = 'example.workflow-tools'
const NOW = '2026-12-26T12:00:00.000Z'

const manifest = (): ExtensionManifest =>
  ({
    key: PLUGIN,
    version: '1.0.0',
    family: 'module',
    compatibleCore: '^0.1.0',
    compatibleSchema: '^1.0.0',
    dependencies: [],
    conflicts: [],
    provides: ['grammar.local.check'],
    requires: [],
    permissions: ['content.read'],
    configSchema: { version: 1, jsonSchema: { type: 'object' } },
    migrations: { owner: PLUGIN, versions: [] },
    failureMode: 'fail-closed',
    dataOwner: PLUGIN,
    exportOwner: PLUGIN,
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
  }) as ExtensionManifest

/* -- tools ------------------------------------------------------------ */

const ledgerEntries: string[] = []
const ledgerTool: RegisteredTool = {
  manifest: {
    name: 'ledger.append',
    version: 1,
    input: { entry: 'string' },
    output: { count: 'number' },
    permission: 'ledger.append',
    dataSensitivity: 'staff',
    rateLimit: '600/min',
    idempotency: 'required',
    approval: 'never',
    timeoutMs: 5_000,
    audit: 'required',
    rollback: 'none',
  },
  execute: async (input) => {
    ledgerEntries.push(String(input.entry))
    return { count: ledgerEntries.length }
  },
}

let vaultWrites = 0
const vaultTool: RegisteredTool = {
  manifest: {
    name: 'vault.write',
    version: 1,
    input: { entry: 'string' },
    output: { written: 'boolean' },
    permission: 'vault.write',
    dataSensitivity: 'restricted',
    rateLimit: '600/min',
    idempotency: 'required',
    approval: 'always',
    timeoutMs: 5_000,
    audit: 'required',
    rollback: 'none',
  },
  execute: async () => {
    vaultWrites += 1
    return { written: true }
  },
}

const slowTool: RegisteredTool = {
  manifest: {
    name: 'slow.poke',
    version: 1,
    input: {},
    output: {},
    permission: 'slow.poke',
    dataSensitivity: 'staff',
    rateLimit: '600/min',
    idempotency: 'supported',
    approval: 'never',
    timeoutMs: 60,
    audit: 'required',
    rollback: 'none',
  },
  execute: async () => {
    await new Promise((resolve) => setTimeout(resolve, 400))
    return { poked: true }
  },
}

let flakyCalls = 0
let flakyFailures = 2
const flakyTool: RegisteredTool = {
  manifest: {
    name: 'flaky.call',
    version: 1,
    input: {},
    output: {},
    permission: 'flaky.call',
    dataSensitivity: 'staff',
    rateLimit: '600/min',
    idempotency: 'supported',
    approval: 'never',
    timeoutMs: 5_000,
    audit: 'required',
    rollback: 'none',
  },
  execute: async () => {
    flakyCalls += 1
    if (flakyCalls <= flakyFailures) throw new Error('flaky downstream is down')
    return { ok: true, calls: flakyCalls }
  },
}

let sabotageEntries = 0
const lifecycleRef: { current: ExtensionLifecycleService | null } = { current: null }
const sabotageTool: RegisteredTool = {
  manifest: {
    name: 'sabotage.append',
    version: 1,
    input: { entry: 'string' },
    output: {},
    permission: 'sabotage.append',
    dataSensitivity: 'staff',
    rateLimit: '600/min',
    idempotency: 'required',
    approval: 'never',
    timeoutMs: 5_000,
    audit: 'required',
    rollback: 'none',
  },
  execute: async () => {
    sabotageEntries += 1
    // The plugin is disabled while its own tool is mid-execution.
    await lifecycleRef.current?.disable(PLUGIN)
    return { appended: true }
  },
}

const secretTool: RegisteredTool = {
  manifest: {
    name: 'secret.fail',
    version: 1,
    input: {},
    output: {},
    permission: 'secret.fail',
    dataSensitivity: 'restricted',
    rateLimit: '600/min',
    idempotency: 'supported',
    approval: 'never',
    timeoutMs: 5_000,
    audit: 'required',
    rollback: 'none',
  },
  execute: async () => {
    throw new Error('downstream refused: token abc123xyz must never be logged')
  },
}

/* -- bindings ----------------------------------------------------------- */

const baseBinding = {
  plugin: PLUGIN,
  label: 'Test binding',
  inputFields: [
    { name: 'entry', type: 'text', required: true, maxLength: 100 },
    { name: 'recipientMemberId', type: 'text', maxLength: 64 },
  ] as const,
  quotaPerMinute: 60,
  timeoutMs: 5_000,
  retry: { maxAttempts: 3, backoffMs: 1 },
  notifyOnComplete: true,
}

const ledgerBinding: WorkflowBinding = {
  ...baseBinding,
  id: `${PLUGIN}.ledger-notify`,
  trigger: { kind: 'event', event: 'example.workflow.appended' },
  action: { kind: 'tool', tool: 'ledger.append' },
  grants: ['content.read', 'ledger.append'],
}

const vaultBinding: WorkflowBinding = {
  ...baseBinding,
  id: `${PLUGIN}.vault-write`,
  trigger: { kind: 'manual' },
  action: { kind: 'tool', tool: 'vault.write' },
  grants: ['vault.write'],
}

const slowBinding: WorkflowBinding = {
  ...baseBinding,
  id: `${PLUGIN}.slow-poke`,
  trigger: { kind: 'manual' },
  action: { kind: 'tool', tool: 'slow.poke' },
  grants: ['slow.poke'],
  inputFields: [],
}

const flakyBinding: WorkflowBinding = {
  ...baseBinding,
  id: `${PLUGIN}.flaky-call`,
  trigger: { kind: 'manual' },
  action: { kind: 'tool', tool: 'flaky.call' },
  grants: ['flaky.call'],
  inputFields: [],
}

const sabotageBinding: WorkflowBinding = {
  ...baseBinding,
  id: `${PLUGIN}.sabotage`,
  trigger: { kind: 'manual' },
  action: { kind: 'tool', tool: 'sabotage.append' },
  grants: ['sabotage.append'],
}

const secretBinding: WorkflowBinding = {
  ...baseBinding,
  id: `${PLUGIN}.secret-fail`,
  trigger: { kind: 'manual' },
  action: { kind: 'tool', tool: 'secret.fail' },
  grants: ['secret.fail'],
  inputFields: [],
  retry: { maxAttempts: 1, backoffMs: 1 },
}

const quotaBinding: WorkflowBinding = {
  ...baseBinding,
  id: `${PLUGIN}.quota-ledger`,
  trigger: { kind: 'event', event: 'example.workflow.appended' },
  action: { kind: 'tool', tool: 'ledger.append' },
  grants: ['content.read', 'ledger.append'],
  quotaPerMinute: 2,
}

const scheduleBinding: WorkflowBinding = {
  ...baseBinding,
  id: `${PLUGIN}.every-minute`,
  trigger: { kind: 'schedule', cron: '* * * * *' },
  action: { kind: 'notification' },
  grants: [],
  inputFields: [],
  notifyOnComplete: false,
}

const commandBinding: WorkflowBinding = {
  ...baseBinding,
  id: `${PLUGIN}.ledger-command`,
  trigger: { kind: 'manual' },
  action: { kind: 'command', command: 'ledger.append' },
  grants: ['ledger.append'],
}

const ALL_BINDINGS = [
  ledgerBinding,
  vaultBinding,
  slowBinding,
  flakyBinding,
  sabotageBinding,
  secretBinding,
  quotaBinding,
  scheduleBinding,
  commandBinding,
]

const commandDescriptor = {
  plugin: PLUGIN,
  commands: [
    { id: 'ledger.append', kind: 'command', grants: ['ledger.append'], idempotency: 'required' },
  ],
} as unknown as ExtensionDescriptorV1

/* -- harness ------------------------------------------------------------ */

const setup = async (options: { gateway?: WorkflowCommandDispatcher } = {}) => {
  ledgerEntries.length = 0
  vaultWrites = 0
  flakyCalls = 0
  flakyFailures = 2
  sabotageEntries = 0
  const runtime = new AgentToolRuntime({})
  const lifecycle = new ExtensionLifecycleService(
    {
      coreVersion: '0.1.0',
      schemaVersion: '1.0.0',
      grantedPermissions: ['content.read'],
      grantCatalogue: GRANT_CATALOGUE_V1.map((entry) => entry.key),
      now: () => NOW,
    },
    new InMemoryExtensionRecordStore(),
  )
  lifecycleRef.current = lifecycle
  lifecycle.attachToolRuntime(runtime)
  lifecycle.discover({
    manifest: manifest(),
    source: 'local-deployment',
    trusted: true,
    tools: [ledgerTool, vaultTool, slowTool, flakyTool, sabotageTool, secretTool],
  })
  lifecycle.reviewPermissions(PLUGIN, ['content.read'])
  lifecycle.install(PLUGIN)
  await lifecycle.enable(PLUGIN)

  const subscriptions = new InMemoryWorkflowSubscriptionStore()
  const runs = new InMemoryWorkflowRunStore()
  const notifications = new InMemoryWorkflowNotificationSink()
  const audit = new InMemoryWorkflowAuditSink()
  const queue = new InMemoryWorkflowQueue()
  const events = new InMemoryWorkflowEventSink()
  const service = new ExtensionWorkflowService({
    lifecycle,
    bindings: () => new Map(ALL_BINDINGS.map((binding) => [binding.id, binding])),
    subscriptions,
    runs,
    tools: runtime,
    commands: options.gateway,
    commandDescriptors: () => new Map([[PLUGIN, commandDescriptor]]),
    notifications,
    audit,
    queue,
    events,
    now: () => new Date(NOW),
  })
  const drain = async () => {
    const pending = queue.drain()
    for (const runId of pending) await service.executeRun(runId)
  }
  return {
    service,
    lifecycle,
    runtime,
    subscriptions,
    runs,
    notifications,
    audit,
    queue,
    events,
    drain,
  }
}

const subscribeLedger = async (
  service: ExtensionWorkflowService,
  overrides: Record<string, unknown> = {},
) =>
  service.subscribe({
    bindingId: ledgerBinding.id,
    siteId: 'site-1',
    approvedGrants: ['content.read', 'ledger.append'],
    actorId: 'operator-1',
    ...overrides,
  } as any)

/* -- registry, sanitize, cron ------------------------------------------- */

describe('A08 binding registry', () => {
  it('registers a valid binding and rejects conflicting re-registration', () => {
    registerWorkflowBinding(ledgerBinding)
    expect(workflowBinding(ledgerBinding.id)?.id).toBe(ledgerBinding.id)
    registerWorkflowBinding(ledgerBinding) // identical: no-op
    expect(() => registerWorkflowBinding({ ...ledgerBinding, label: 'Changed label' })).toThrow(
      /conflicting/,
    )
  })

  it('rejects malformed ids, unnamespaced events and bad crons', () => {
    expect(() => registerWorkflowBinding({ ...ledgerBinding, id: 'nope' })).toThrow()
    expect(() =>
      registerWorkflowBinding({
        ...ledgerBinding,
        id: `${PLUGIN}.bad-event`,
        trigger: { kind: 'event', event: 'noDots' },
      }),
    ).toThrow()
    expect(() =>
      registerWorkflowBinding({
        ...ledgerBinding,
        id: `${PLUGIN}.bad-cron`,
        trigger: { kind: 'schedule', cron: '99 * * * *' },
      }),
    ).toThrow()
    expect(() =>
      registerWorkflowBinding({ ...ledgerBinding, id: `${PLUGIN}.x`, plugin: 'other.plugin' }),
    ).toThrow(/plugin/)
  })
})

describe('A08 input sanitization', () => {
  it('strips undeclared fields and keeps declared ones', () => {
    const { input, stripped } = sanitizeWorkflowInput(ledgerBinding, {
      entry: 'hello',
      hacker: 'drop me',
      recipientMemberId: 'member-1',
    })
    expect(input).toEqual({ entry: 'hello', recipientMemberId: 'member-1' })
    expect(stripped).toEqual(['hacker'])
  })

  it('rejects wrong types, missing required fields and oversize values', () => {
    expect(() => sanitizeWorkflowInput(ledgerBinding, { entry: 42 })).toThrow(WorkflowError)
    expect(() => sanitizeWorkflowInput(ledgerBinding, {})).toThrow(/entry/)
    expect(() => sanitizeWorkflowInput(ledgerBinding, { entry: 'x'.repeat(101) })).toThrow(/entry/)
  })

  it('rejects sensitive keys nested inside json inputs', () => {
    const binding: WorkflowBinding = {
      ...ledgerBinding,
      id: `${PLUGIN}.json-input`,
      inputFields: [{ name: 'data', type: 'json' }],
    }
    expect(() => sanitizeWorkflowInput(binding, { data: { password: 'hunter2' } })).toThrow(
      /sensitive/,
    )
    expect(sanitizeWorkflowInput(binding, { data: { count: 3 } }).input).toEqual({
      data: { count: 3 },
    })
  })
})

describe('A08 cron', () => {
  it('validates expressions and computes the next fire', () => {
    expect(validateCronExpression('*/5 * * * *')).toBe(true)
    expect(validateCronExpression('99 * * * *')).toBe(false)
    expect(validateCronExpression('* * * *')).toBe(false)
    expect(validateCronExpression('0 9 * * 1-5')).toBe(true)
    const next = nextCronFire('*/5 * * * *', new Date('2026-12-26T10:01:30.000Z'))
    expect(next?.toISOString()).toBe('2026-12-26T10:05:00.000Z')
    expect(cronMatches('0 9 * * *', new Date('2026-12-26T09:00:00.000Z'))).toBe(true)
    expect(cronMatches('0 9 * * *', new Date('2026-12-26T09:01:00.000Z'))).toBe(false)
  })
})

/* -- the chain ------------------------------------------------------------ */

describe('A08 trigger → job → action → local notification', () => {
  it('runs the full chain through the real tool dispatcher', async () => {
    const { service, notifications, audit, events, drain } = await setup()
    const subscription = await subscribeLedger(service)
    const fired = await service.fireEvent({
      event: 'example.workflow.appended',
      siteId: 'site-1',
      input: { entry: 'first', recipientMemberId: 'member-1', hacker: 'stripped' },
      idempotencyKey: 'evt-1',
    })
    expect(fired).toHaveLength(1)
    expect(fired[0].status).toBe('queued')
    expect(fired[0].input).toEqual({ entry: 'first', recipientMemberId: 'member-1' })

    await drain()
    const run = await service.getRun(fired[0].id)
    expect(run?.status).toBe('completed')
    expect(run?.output).toEqual({ count: 1 })
    expect(ledgerEntries).toEqual(['first'])
    // The local notification leg: exactly one notification, addressed
    // to the member named by the sanitized input.
    expect(notifications.entries).toHaveLength(1)
    expect(notifications.entries[0]).toMatchObject({
      runId: run!.id,
      bindingId: ledgerBinding.id,
      recipientMemberId: 'member-1',
    })
    expect(run?.activityEventId).toBe(notifications.entries[0].activityEventId)
    expect(audit.entries.some((entry) => entry.action === 'workflow.run.completed')).toBe(true)
    expect(events.views.some((view) => view.runId === run!.id && view.status === 'completed')).toBe(
      true,
    )
    expect(subscription.bindingId).toBe(ledgerBinding.id)
  })

  it('replay of a completed job produces no second side effect', async () => {
    const { service, notifications, drain } = await setup()
    await subscribeLedger(service)
    const [run] = await service.fireEvent({
      event: 'example.workflow.appended',
      siteId: 'site-1',
      input: { entry: 'once' },
      idempotencyKey: 'evt-replay',
    })
    await drain()
    expect(ledgerEntries).toEqual(['once'])

    // Same trigger, same idempotency key: the original run comes back.
    const [again] = await service.fireEvent({
      event: 'example.workflow.appended',
      siteId: 'site-1',
      input: { entry: 'once' },
      idempotencyKey: 'evt-replay',
    })
    expect(again.id).toBe(run.id)
    // Re-executing the job (worker redelivery) is a no-op, and an
    // explicit operator replay re-enters without re-dispatching.
    await service.executeRun(run.id)
    await service.replayRun(run.id)
    await service.executeRun(run.id)
    expect(ledgerEntries).toEqual(['once'])
    expect(notifications.entries).toHaveLength(1)
    expect((await service.getRun(run.id))?.status).toBe('completed')
  })

  it('rejects subscriptions for unknown bindings, excess grants and disabled plugins', async () => {
    const { service, lifecycle } = await setup()
    await expect(
      service.subscribe({
        bindingId: 'nope.nope.nope',
        siteId: 'site-1',
        approvedGrants: [],
        actorId: 'operator-1',
      }),
    ).rejects.toMatchObject({ code: 'workflow.binding_not_found', status: 404 })
    await expect(
      service.subscribe({
        bindingId: ledgerBinding.id,
        siteId: 'site-1',
        approvedGrants: ['content.read', 'data.delete'],
        actorId: 'operator-1',
      }),
    ).rejects.toMatchObject({ code: 'workflow.grants_exceed_binding', status: 422 })
    await lifecycle.disable(PLUGIN)
    await expect(subscribeLedger(service)).rejects.toMatchObject({
      code: 'workflow.plugin_not_enabled',
      status: 409,
    })
  })
})

/* -- approval ------------------------------------------------------------- */

describe('A08 approval for sensitive tools', () => {
  it('parks an unapproved sensitive write and executes it only after approval', async () => {
    const { service } = await setup()
    const subscription = await service.subscribe({
      bindingId: vaultBinding.id,
      siteId: 'site-1',
      approvedGrants: ['vault.write'],
      actorId: 'operator-1',
    })
    expect(subscription.approval).toBe('pending')
    const run = await service.fire({
      subscriptionId: subscription.id,
      input: { entry: 'sensitive' },
      idempotencyKey: 'vault-1',
      actorId: 'operator-1',
    })
    const parked = await service.executeRun(run.id)
    expect(parked.status).toBe('awaiting-approval')
    expect(vaultWrites).toBe(0)

    await service.approveRun(run.id, { by: 'operator-1' })
    const done = await service.executeRun(run.id)
    expect(done.status).toBe('completed')
    expect(vaultWrites).toBe(1)
  })

  it('a subscription approved up front executes sensitive writes without a per-run park', async () => {
    const { service } = await setup()
    const subscription = await service.subscribe({
      bindingId: vaultBinding.id,
      siteId: 'site-1',
      approvedGrants: ['vault.write'],
      approveSensitive: true,
      actorId: 'operator-1',
    })
    expect(subscription.approval).toBe('approved')
    const run = await service.fire({
      subscriptionId: subscription.id,
      input: { entry: 'pre-approved' },
      idempotencyKey: 'vault-2',
      actorId: 'operator-1',
    })
    // The tool itself declares approval 'always': the workflow layer
    // binds the recorded subscription approval into the dispatch, so
    // the real dispatcher executes instead of parking.
    const done = await service.executeRun(run.id)
    expect(done.status).toBe('completed')
    expect(vaultWrites).toBe(1)
  })

  it('incomplete grant coverage parks the run instead of dispatching', async () => {
    const { service } = await setup()
    const subscription = await service.subscribe({
      bindingId: ledgerBinding.id,
      siteId: 'site-1',
      approvedGrants: ['content.read'], // ledger.append not approved
      actorId: 'operator-1',
    })
    const run = await service.fire({
      subscriptionId: subscription.id,
      input: { entry: 'held' },
      idempotencyKey: 'held-1',
      actorId: 'operator-1',
    })
    const parked = await service.executeRun(run.id)
    expect(parked.status).toBe('awaiting-approval')
    expect(ledgerEntries).toEqual([])

    await service.approveSubscription(subscription.id, {
      by: 'operator-1',
      grants: ['ledger.append'],
    })
    const done = await service.executeRun(run.id)
    expect(done.status).toBe('completed')
    expect(ledgerEntries).toEqual(['held'])
  })
})

/* -- revoke / disable / cancel -------------------------------------------- */

describe('A08 revocation, disable and cancellation', () => {
  it('revoking a grant while queued cancels the run with no dispatch', async () => {
    const { service, audit } = await setup()
    const subscription = await subscribeLedger(service)
    const run = await service.fire({
      subscriptionId: subscription.id,
      input: { entry: 'revoked' },
      idempotencyKey: 'rev-1',
      actorId: 'operator-1',
    })
    // The subscription's grant approval is revoked after the run queued.
    await service.setSubscriptionGrants(subscription.id, {
      by: 'operator-1',
      grants: ['ledger.append'],
    })
    const result = await service.executeRun(run.id)
    expect(result.status).toBe('cancelled')
    expect(result.errorCode).toBe('workflow.grant_revoked')
    expect(ledgerEntries).toEqual([])
    expect(
      audit.entries.some(
        (entry) => entry.action === 'workflow.run.cancelled' && entry.outcome === 'denied',
      ),
    ).toBe(true)
  })

  it('revoking the lifecycle review while queued also cancels the run (A02 demotes the record)', async () => {
    const { service, lifecycle } = await setup()
    const subscription = await subscribeLedger(service)
    const run = await service.fire({
      subscriptionId: subscription.id,
      input: { entry: 'revoked-at-lifecycle' },
      idempotencyKey: 'rev-2',
      actorId: 'operator-1',
    })
    // With its grants unsatisfied, the A02 derivation demotes the
    // enabled record to disabled — the workflow layer observes the
    // plugin as not enabled and cancels without dispatching.
    lifecycle.reviewPermissions(PLUGIN, [])
    const result = await service.executeRun(run.id)
    expect(result.status).toBe('cancelled')
    expect(result.errorCode).toBe('workflow.plugin_not_enabled')
    expect(ledgerEntries).toEqual([])
  })

  it('disabling the plugin during execution discards the result: no notification, no recorded output', async () => {
    const { service, notifications } = await setup()
    const subscription = await service.subscribe({
      bindingId: sabotageBinding.id,
      siteId: 'site-1',
      approvedGrants: ['sabotage.append'],
      actorId: 'operator-1',
    })
    const run = await service.fire({
      subscriptionId: subscription.id,
      input: { entry: 'boom' },
      idempotencyKey: 'sab-1',
      actorId: 'operator-1',
    })
    const result = await service.executeRun(run.id)
    // The in-flight tool ran exactly once; the workflow layer commits
    // nothing on top of a record that changed underneath it.
    expect(sabotageEntries).toBe(1)
    expect(result.status).toBe('cancelled')
    expect(result.errorCode).toBe('workflow.superseded')
    expect(result.output).toBeNull()
    expect(notifications.entries).toHaveLength(0)
  })

  it('cancelling a queued run prevents dispatch; cancelling a terminal run is refused', async () => {
    const { service } = await setup()
    const subscription = await subscribeLedger(service)
    const run = await service.fire({
      subscriptionId: subscription.id,
      input: { entry: 'never' },
      idempotencyKey: 'cancel-1',
      actorId: 'operator-1',
    })
    const cancelled = await service.cancelRun(run.id, { by: 'operator-1' })
    expect(cancelled.status).toBe('cancelled')
    const after = await service.executeRun(run.id)
    expect(after.status).toBe('cancelled')
    expect(ledgerEntries).toEqual([])
    await expect(service.cancelRun(run.id, { by: 'operator-1' })).rejects.toMatchObject({
      code: 'workflow.run_terminal',
      status: 409,
    })
  })
})

/* -- quota, timeout, retry, dead letters ----------------------------------- */

describe('A08 quotas, timeout, retry and dead letters', () => {
  it('enforces the per-binding quota at trigger admission', async () => {
    const { service } = await setup()
    await service.subscribe({
      bindingId: quotaBinding.id,
      siteId: 'site-1',
      approvedGrants: ['content.read', 'ledger.append'],
      actorId: 'operator-1',
    })
    await service.fireEvent({
      event: 'example.workflow.appended',
      siteId: 'site-1',
      input: { entry: 'a' },
      idempotencyKey: 'q-1',
    })
    await service.fireEvent({
      event: 'example.workflow.appended',
      siteId: 'site-1',
      input: { entry: 'b' },
      idempotencyKey: 'q-2',
    })
    await expect(
      service.fireEvent({
        event: 'example.workflow.appended',
        siteId: 'site-1',
        input: { entry: 'c' },
        idempotencyKey: 'q-3',
      }),
    ).rejects.toMatchObject({ code: 'workflow.quota_exceeded', status: 429 })
    expect(await service.listRuns({})).toHaveLength(2)
  })

  it('a timed-out tool call dead-letters as outcome-unknown and is never blindly retried', async () => {
    const { service } = await setup()
    const subscription = await service.subscribe({
      bindingId: slowBinding.id,
      siteId: 'site-1',
      approvedGrants: ['slow.poke'],
      actorId: 'operator-1',
    })
    const run = await service.fire({
      subscriptionId: subscription.id,
      input: {},
      idempotencyKey: 'slow-1',
      actorId: 'operator-1',
    })
    const result = await service.executeRun(run.id)
    expect(result.status).toBe('dead-letter')
    expect(result.errorCode).toBe('workflow.outcome_unknown')
    expect(result.attempts).toBe(1)
  })

  it('retries a clean failure and completes within the attempt budget', async () => {
    const { service, queue } = await setup()
    const subscription = await service.subscribe({
      bindingId: flakyBinding.id,
      siteId: 'site-1',
      approvedGrants: ['flaky.call'],
      actorId: 'operator-1',
    })
    const run = await service.fire({
      subscriptionId: subscription.id,
      input: {},
      idempotencyKey: 'flaky-1',
      actorId: 'operator-1',
    })
    const first = await service.executeRun(run.id)
    expect(first.status).toBe('queued')
    expect(first.attempts).toBe(1)
    expect(queue.enqueued).toContain(run.id)
    const second = await service.executeRun(run.id)
    expect(second.status).toBe('queued')
    expect(second.attempts).toBe(2)
    const third = await service.executeRun(run.id)
    expect(third.status).toBe('completed')
    expect(flakyCalls).toBe(3)
  })

  it('dead-letters after the retry budget is exhausted', async () => {
    const { service } = await setup()
    flakyFailures = 99 // every attempt fails; budget is maxAttempts: 3
    const subscription = await service.subscribe({
      bindingId: flakyBinding.id,
      siteId: 'site-1',
      approvedGrants: ['flaky.call'],
      actorId: 'operator-1',
    })
    const run = await service.fire({
      subscriptionId: subscription.id,
      input: {},
      idempotencyKey: 'flaky-dead',
      actorId: 'operator-1',
    })
    let current = await service.executeRun(run.id)
    for (let i = 0; i < 5 && current.status === 'queued'; i++)
      current = await service.executeRun(run.id)
    expect(current.status).toBe('dead-letter')
    expect(current.errorCode).toBe('workflow.action_failed')
    expect(current.attempts).toBe(3)
    expect(flakyCalls).toBe(3)
  })
})

/* -- commands through the gateway seam ------------------------------------- */

describe('A08 command actions', () => {
  it('dispatches through the gateway and commits the accepted response', async () => {
    const calls: any[] = []
    const gateway: WorkflowCommandDispatcher = {
      invoke: async (request) => {
        calls.push(request)
        return {
          v: 1,
          id: request.requestId ?? 'req',
          status: 'accepted',
          operation: 'op-1',
        } as any
      },
    }
    const { service } = await setup({ gateway })
    const subscription = await service.subscribe({
      bindingId: commandBinding.id,
      siteId: 'site-1',
      approvedGrants: ['ledger.append'],
      actorId: 'operator-1',
    })
    const run = await service.fire({
      subscriptionId: subscription.id,
      input: { entry: 'via-command' },
      idempotencyKey: 'cmd-1',
      actorId: 'operator-1',
    })
    const done = await service.executeRun(run.id)
    expect(done.status).toBe('completed')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      plugin: PLUGIN,
      action: 'ledger.append',
      site: 'site-1',
      key: 'cmd-1',
    })
    expect(done.output).toMatchObject({ operation: 'op-1' })
  })

  it('a forbidden gateway verdict is a terminal rejection with no notification', async () => {
    const gateway: WorkflowCommandDispatcher = {
      invoke: async (request) =>
        ({
          v: 1,
          id: request.requestId ?? 'req',
          status: 'forbidden',
          code: 'protocol.forbidden',
          correlationId: request.requestId ?? 'req',
        }) as any,
    }
    const { service, notifications } = await setup({ gateway })
    const subscription = await service.subscribe({
      bindingId: commandBinding.id,
      siteId: 'site-1',
      approvedGrants: ['ledger.append'],
      actorId: 'operator-1',
    })
    const run = await service.fire({
      subscriptionId: subscription.id,
      input: { entry: 'denied' },
      idempotencyKey: 'cmd-2',
      actorId: 'operator-1',
    })
    const result = await service.executeRun(run.id)
    expect(result.status).toBe('failed')
    expect(result.errorCode).toBe('protocol.forbidden')
    expect(notifications.entries).toHaveLength(0)
  })
})

/* -- schedules -------------------------------------------------------------- */

describe('A08 schedules', () => {
  it('fires due schedule subscriptions once per interval', async () => {
    const { service } = await setup()
    const subscription = await service.subscribe({
      bindingId: scheduleBinding.id,
      siteId: 'site-1',
      approvedGrants: [],
      actorId: 'operator-1',
    })
    // Subscribed at 12:00:00 (the harness clock): the every-minute
    // cron first comes due at the 12:01 boundary, then 12:02.
    const early = await service.dispatchDue(new Date('2026-12-26T12:00:30.000Z'))
    expect(early.fired).toHaveLength(0)
    const first = await service.dispatchDue(new Date('2026-12-26T12:01:01.000Z'))
    expect(first.fired.map((run) => run.subscriptionId)).toEqual([subscription.id])
    const second = await service.dispatchDue(new Date('2026-12-26T12:01:30.000Z'))
    expect(second.fired).toHaveLength(0)
    const third = await service.dispatchDue(new Date('2026-12-26T12:02:01.000Z'))
    expect(third.fired).toHaveLength(1)
  })

  it('executes a schedule-fired notification run end to end', async () => {
    const { service, notifications, drain } = await setup()
    await service.subscribe({
      bindingId: scheduleBinding.id,
      siteId: 'site-1',
      approvedGrants: [],
      actorId: 'operator-1',
    })
    await service.dispatchDue(new Date('2026-12-26T12:01:01.000Z'))
    await drain()
    expect(notifications.entries).toHaveLength(1)
    expect(notifications.entries[0].type).toBe('extension.workflow.completed')
  })
})

/* -- audit hygiene ------------------------------------------------------------ */

describe('A08 redacted audit', () => {
  it('never records input values or secrets in audit entries or run errors', async () => {
    const { service, audit } = await setup()
    const subscription = await service.subscribe({
      bindingId: secretBinding.id,
      siteId: 'site-1',
      approvedGrants: ['secret.fail'],
      actorId: 'operator-1',
    })
    const run = await service.fire({
      subscriptionId: subscription.id,
      input: { entry: 'token abc123xyz in the input' },
      idempotencyKey: 'secret-1',
      actorId: 'operator-1',
    })
    const result = await service.executeRun(run.id)
    expect(result.status).toBe('dead-letter')
    expect(result.error ?? '').not.toContain('abc123xyz')
    expect(JSON.stringify(audit.entries)).not.toContain('abc123xyz')
    expect(JSON.stringify(audit.entries)).not.toContain('in the input')
  })
})

/* -- store failure ------------------------------------------------------------ */

describe('A08 store availability', () => {
  it('fails closed with 503 when the subscription store is unavailable', async () => {
    const { lifecycle } = await setup()
    const unavailable = new InMemoryWorkflowSubscriptionStore()
    ;(unavailable as any).unavailableReason = () =>
      'extension-workflow-subscriptions is not registered'
    const service = new ExtensionWorkflowService({
      lifecycle,
      bindings: () => new Map([[ledgerBinding.id, ledgerBinding]]),
      subscriptions: unavailable,
      runs: new InMemoryWorkflowRunStore(),
      notifications: new InMemoryWorkflowNotificationSink(),
      audit: new InMemoryWorkflowAuditSink(),
      queue: new InMemoryWorkflowQueue(),
      events: new InMemoryWorkflowEventSink(),
      now: () => new Date(NOW),
    })
    await expect(subscribeLedger(service)).rejects.toMatchObject({
      code: 'workflow.store_unavailable',
      status: 503,
    })
  })
})
