/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A08: open workflows and jobs over the real admin route.
//
// Harness: the same mock-Payload pattern as the A06/A07 suites — the
// REAL route handler, the REAL lifecycle service, the REAL workflow
// service composed by createPayloadWorkflowService over the REAL
// Payload-backed subscription/run stores, notification/audit/event
// sinks and Payload-Jobs queue (reading the mock pools). The tool
// dispatch is the real AgentToolRuntime with the example extension's
// real deterministic tool.
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { POST } from '../../src/app/(frontend)/api/admin/integrations/route'
import { ExtensionWorkflowService } from '../../src/modules/extensions/workflows'
import {
  PayloadWorkflowRunStore,
  PayloadWorkflowSubscriptionStore,
} from '../../src/modules/extensions/workflow-store'
import {
  InMemoryWorkflowAuditSink,
  InMemoryWorkflowEventSink,
  InMemoryWorkflowNotificationSink,
  InMemoryWorkflowQueue,
} from '../../src/modules/extensions/workflows'

const pools = new Map<string, any[]>()
const queuedJobs: any[] = []

const matchesWhere = (doc: any, where: any): boolean => {
  if (!where) return true
  return Object.entries(where).every(([field, condition]: [string, any]) => {
    if (condition && typeof condition === 'object' && 'equals' in condition)
      return String(doc[field]) === String(condition.equals)
    if (condition && typeof condition === 'object' && 'in' in condition)
      return (condition.in as unknown[]).map(String).includes(String(doc[field]))
    return true
  })
}

const mockPayload = {
  auth: vi.fn(async () => ({ user: { id: 'admin-1', role: 'owner' } })),
  find: vi.fn(async (args: any) => {
    const pool = pools.get(args.collection) ?? []
    return { docs: pool.filter((doc) => matchesWhere(doc, args.where)) }
  }),
  findByID: vi.fn(async (args: any) => {
    const pool = pools.get(args.collection) ?? []
    return pool.find((doc) => String(doc.id) === String(args.id)) ?? null
  }),
  create: vi.fn(async (args: any) => {
    const doc = { id: `doc-${Math.random().toString(36).slice(2)}`, ...args.data }
    const pool = pools.get(args.collection) ?? []
    pool.push(doc)
    pools.set(args.collection, pool)
    return doc
  }),
  update: vi.fn(async (args: any) => {
    const pool = pools.get(args.collection) ?? []
    const index = pool.findIndex((doc) => String(doc.id) === String(args.id))
    if (index >= 0) {
      pool[index] = { ...pool[index], ...args.data }
      return pool[index]
    }
    return { id: args.id, ...args.data }
  }),
  delete: vi.fn(async (args: any) => {
    const pool = pools.get(args.collection) ?? []
    pools.set(
      args.collection,
      pool.filter((doc) => String(doc.id) !== String(args.id)),
    )
    return { docs: [] }
  }),
  count: vi.fn(async () => ({ totalDocs: 1 })),
  jobs: {
    queue: vi.fn(async (args: any) => {
      queuedJobs.push(args)
      return { id: `job-${queuedJobs.length}` }
    }),
  },
}

vi.mock('@payload-config', () => ({ default: Promise.resolve({}) }))
vi.mock('payload', () => ({
  getPayload: vi.fn(async () => mockPayload),
}))

vi.mock('@/modules/payload-domains', async () => {
  const { OPTIONAL_MODULES } = await import('../../src/modules/module-registry')
  return {
    registeredPayloadDomains: () => ({
      collections: OPTIONAL_MODULES.flatMap((entry) =>
        entry.collections.map((slug) => ({ slug, fields: [] })),
      ),
      globals: OPTIONAL_MODULES.flatMap((entry) =>
        (entry.globals ?? []).map((slug) => ({ slug, fields: [] })),
      ),
      tasks: OPTIONAL_MODULES.flatMap((entry) =>
        (entry.tasks ?? []).map((slug) => ({ slug, fields: [] })),
      ),
    }),
  }
})

vi.mock('@/modules/presentation/packages', () => ({
  discoverThemes: async () => [],
}))

vi.mock('@/modules/presentation/contracts', () => ({
  RENEGADE_PRESENTATION_VERSION: '1.1.0',
}))

const post = (body: Record<string, unknown>) =>
  POST(
    new Request('http://localhost/api/admin/integrations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

const asOperator = () =>
  mockPayload.auth.mockResolvedValue({ user: { id: 'admin-1', role: 'owner' } } as any)
const asSiteAdmin = () =>
  mockPayload.auth.mockResolvedValue({
    user: { id: 'admin-2', role: 'administrator', authorizedSiteIds: ['site-1'] },
  } as any)
const asSubscriber = () =>
  mockPayload.auth.mockResolvedValue({ user: { id: 'user-1', role: 'subscriber' } } as any)

const enableExample = async () => {
  expect((await post({ action: 'extensions.install', key: 'example.health-check' })).status).toBe(
    200,
  )
  expect((await post({ action: 'extensions.enable', key: 'example.health-check' })).status).toBe(
    200,
  )
}

describe('A08 workflows — operator flow over the real route', () => {
  beforeEach(() => {
    pools.clear()
    queuedJobs.length = 0
    asOperator()
    pools.set('sites', [{ id: 'site-1', name: 'Site One' }])
  })

  it('lists the native bindings with their plugin state', async () => {
    await enableExample()
    const res = await post({ action: 'workflows.list' })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.canOperate).toBe(true)
    const ids = body.bindings.map((entry: any) => entry.id)
    expect(ids).toEqual(
      expect.arrayContaining([
        'example.health-check.health-notify',
        'example.health-check.health-sweep',
      ]),
    )
    expect(
      body.bindings.find((entry: any) => entry.id === 'example.health-check.health-notify'),
    ).toMatchObject({
      plugin: 'example.health-check',
      pluginState: 'enabled',
      trigger: { kind: 'event', event: 'example.health-check.checked' },
      action: { kind: 'tool', tool: 'health.ping' },
      grants: ['health.ping'],
    })
  })

  it('runs trigger → job → action → local notification end to end, and replay adds no second effect', async () => {
    await enableExample()
    const subscribed = await post({
      action: 'workflows.subscribe',
      bindingId: 'example.health-check.health-notify',
      siteId: 'site-1',
      approvedGrants: ['health.ping'],
    })
    expect(subscribed.status).toBe(200)
    const subscription = (await subscribed.json()).subscription
    expect(subscription.approval).toBe('not-required')

    const fired = await post({
      action: 'workflows.fire',
      subscriptionId: subscription.id,
      input: { note: 'route chain', recipientMemberId: 'member-1', injected: 'stripped' },
      idempotencyKey: 'route-1',
    })
    expect(fired.status).toBe(200)
    const run = (await fired.json()).run
    expect(run.status).toBe('queued')
    expect(run.input).toEqual({ note: 'route chain', recipientMemberId: 'member-1' })
    // The job leg: a real Payload Jobs queue entry for the run task.
    expect(queuedJobs).toHaveLength(1)
    expect(queuedJobs[0]).toMatchObject({
      task: 'extension-workflow-run',
      input: { runId: run.id },
      queue: 'operations',
    })

    const executed = await post({ action: 'workflows.execute', runId: run.id })
    expect(executed.status).toBe(200)
    const done = (await executed.json()).run
    expect(done.status).toBe('completed')
    expect(done.output).toEqual({ status: 'healthy', note: 'route chain' })

    // The local notification leg, in the audience system's own stores.
    const activity = pools.get('activity-events') ?? []
    expect(activity).toHaveLength(1)
    expect(activity[0]).toMatchObject({
      site: 'site-1',
      type: 'extension.workflow.completed',
    })
    const notifications = pools.get('notifications') ?? []
    expect(notifications).toHaveLength(1)
    expect(notifications[0]).toMatchObject({
      recipientMember: 'member-1',
      status: 'unread',
      channels: ['in-app'],
    })
    // Status events rode the authorized realtime stream's records.
    const realtime = pools.get('realtime-events') ?? []
    expect(realtime.some((doc) => doc.kind === 'extension.workflow.run')).toBe(true)
    // And the shared audit store carries the workflow trail.
    const auditTrail = (pools.get('integration-audit-events') ?? []).filter((doc) =>
      String(doc.action).startsWith('workflow.'),
    )
    expect(auditTrail.map((doc) => doc.action)).toContain('workflow.run.completed')

    // Replay + re-execution: no second tool effect, no second notification.
    await post({ action: 'workflows.replay', runId: run.id })
    const reExecuted = await post({ action: 'workflows.execute', runId: run.id })
    expect((await reExecuted.json()).run.status).toBe('completed')
    expect(pools.get('activity-events')).toHaveLength(1)
    expect(pools.get('notifications')).toHaveLength(1)
  })

  it('fires an event to every matching subscription and only those', async () => {
    await enableExample()
    await post({
      action: 'workflows.subscribe',
      bindingId: 'example.health-check.health-notify',
      siteId: 'site-1',
      approvedGrants: ['health.ping'],
    })
    await post({
      action: 'workflows.subscribe',
      bindingId: 'example.health-check.health-notify',
      siteId: 'site-2',
      approvedGrants: ['health.ping'],
    })
    const res = await post({
      action: 'workflows.fireEvent',
      event: 'example.health-check.checked',
      siteId: 'site-1',
      input: { note: 'for site one' },
      idempotencyKey: 'evt-route',
    })
    expect(res.status).toBe(200)
    const { runs } = await res.json()
    expect(runs).toHaveLength(1)
    expect(runs[0].siteId).toBe('site-1')
    // Same event + key again: the original run, not a duplicate.
    const again = await post({
      action: 'workflows.fireEvent',
      event: 'example.health-check.checked',
      siteId: 'site-1',
      input: { note: 'for site one' },
      idempotencyKey: 'evt-route',
    })
    expect((await again.json()).runs[0].id).toBe(runs[0].id)
  })

  it('rejects a subscription whose grants exceed the binding, with the frozen error shape', async () => {
    await enableExample()
    const res = await post({
      action: 'workflows.subscribe',
      bindingId: 'example.health-check.health-notify',
      siteId: 'site-1',
      approvedGrants: ['health.ping', 'data.delete'],
    })
    expect(res.status).toBe(422)
    const body = await res.json()
    expect(body.reason ?? body.error).toBeTruthy()
  })
})

describe('A08 workflows — authority per role', () => {
  beforeEach(() => {
    pools.clear()
    queuedJobs.length = 0
    pools.set('sites', [{ id: 'site-1', name: 'Site One' }])
  })

  it('site admin reads but every workflow mutation is operator-only, with reason and recovery', async () => {
    asOperator()
    await enableExample()
    asSiteAdmin()
    expect((await post({ action: 'workflows.list' })).status).toBe(200)
    expect((await post({ action: 'workflows.runs' })).status).toBe(200)
    for (const body of [
      {
        action: 'workflows.subscribe',
        bindingId: 'example.health-check.health-notify',
        siteId: 'site-1',
        approvedGrants: ['health.ping'],
      },
      { action: 'workflows.unsubscribe', subscriptionId: 'x' },
      { action: 'workflows.setEnabled', subscriptionId: 'x', enabled: false },
      { action: 'workflows.grants', subscriptionId: 'x', grants: [] },
      { action: 'workflows.approveSubscription', subscriptionId: 'x' },
      { action: 'workflows.fire', subscriptionId: 'x', input: {} },
      { action: 'workflows.fireEvent', event: 'example.health-check.checked', siteId: 'site-1' },
      { action: 'workflows.execute', runId: 'x' },
      { action: 'workflows.approveRun', runId: 'x' },
      { action: 'workflows.cancel', runId: 'x' },
      { action: 'workflows.replay', runId: 'x' },
    ]) {
      const res = await post(body)
      expect(res.status, JSON.stringify(body)).toBe(403)
      const denied = await res.json()
      expect(denied.error).toContain('operator-only')
      expect(denied.reason).toBeTruthy()
      expect(denied.recovery).toBeTruthy()
    }
  })

  it('subscribers are refused at the staff gate', async () => {
    asSubscriber()
    expect((await post({ action: 'workflows.list' })).status).toBe(403)
    expect((await post({ action: 'workflows.runs' })).status).toBe(403)
  })
})

describe('A08 workflow stores — unregistered collections fail closed', () => {
  it('reports store_unavailable (503) instead of empty truth at floor', async () => {
    const throwingPayload = {
      find: async () => {
        throw new Error("The collection with slug extension-workflow-subscriptions can't be found.")
      },
      create: async () => {
        throw new Error("The collection with slug extension-workflow-subscriptions can't be found.")
      },
      update: async () => {
        throw new Error("The collection with slug extension-workflow-subscriptions can't be found.")
      },
      delete: async () => {
        throw new Error("The collection with slug extension-workflow-subscriptions can't be found.")
      },
    }
    const service = new ExtensionWorkflowService({
      lifecycle: { records: () => [] },
      bindings: () => new Map(),
      subscriptions: new PayloadWorkflowSubscriptionStore(throwingPayload),
      runs: new PayloadWorkflowRunStore(throwingPayload),
      notifications: new InMemoryWorkflowNotificationSink(),
      audit: new InMemoryWorkflowAuditSink(),
      queue: new InMemoryWorkflowQueue(),
      events: new InMemoryWorkflowEventSink(),
    })
    await expect(service.listSubscriptions()).rejects.toMatchObject({
      code: 'workflow.store_unavailable',
      status: 503,
    })
    await expect(service.listRuns()).rejects.toMatchObject({
      code: 'workflow.store_unavailable',
      status: 503,
    })
  })
})
