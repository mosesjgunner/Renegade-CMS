/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A08: open workflows and jobs against REAL PostgreSQL
// and the REAL Payload config — subscribe, fire, execute through the
// real Payload task handlers, notify locally, replay, sweep schedules
// and revoke, all over the persisted stores.
//
// Requires a disposable, migrations-built database; the suite is
// skipped unless A08_PG_URL names one (database name must end in
// _release_acceptance, the repo's fixture-safety convention):
//   A08_PG_URL=postgresql://postgres@127.0.0.1:54332/a08_release_acceptance \
//   DATABASE_URL=<same> RENEGADE_MODULES=all npx vitest run <this file>
import { randomUUID } from 'node:crypto'

import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { createExtensionLifecycleService } from '../../src/modules/extensions/discovery'
import { PayloadExtensionRecordStore } from '../../src/modules/extensions/payload-store'
import { nextCronFire } from '../../src/modules/extensions/workflows'
import { createPayloadWorkflowService } from '../../src/modules/extensions/workflow-service'
import {
  extensionWorkflowDispatchTask,
  extensionWorkflowRunTask,
} from '../../src/modules/extensions/workflow-tasks'

const pgUrl = process.env.A08_PG_URL
const nonce = randomUUID().slice(0, 8)

describe.skipIf(!pgUrl)('A08 PostgreSQL workflow chain', () => {
  let payload: Payload
  let siteId = ''
  let memberId = ''
  let subscriptionId = ''

  const runTask = async (runId: string) =>
    (extensionWorkflowRunTask as any).handler({ input: { runId }, req: { payload } })

  const activityEvents = async () =>
    (
      await payload.find({
        collection: 'activity-events',
        where: {
          and: [{ site: { equals: siteId } }, { type: { equals: 'extension.workflow.completed' } }],
        },
        limit: 100,
        depth: 0,
        overrideAccess: true,
      } as never)
    ).docs as any[]

  beforeAll(async () => {
    if (!pgUrl!.endsWith('_release_acceptance'))
      throw new Error('A08_PG_URL must name a dedicated *_release_acceptance database.')
    payload = await getPayload({ config })

    const site = await payload.create({
      collection: 'sites',
      data: {
        name: `A08 Site ${nonce}`,
        slug: `a08-${nonce}`,
        lifecycle: 'active',
        communityRegistrationPolicy: 'open',
        commentReactionCodes: [],
      } as never,
      overrideAccess: true,
    })
    siteId = String(site.id)

    const member = await payload.create({
      collection: 'members',
      data: { displayName: `A08 Member ${nonce}`, status: 'active' } as never,
      overrideAccess: true,
    })
    memberId = String(member.id)

    const lifecycle = createExtensionLifecycleService(new PayloadExtensionRecordStore(payload))
    await lifecycle.hydrate()
    lifecycle.install('example.health-check')
    await lifecycle.enable('example.health-check')
    await lifecycle.flushPersistence()

    const workflows = await createPayloadWorkflowService(payload)
    const subscription = await workflows.subscribe({
      bindingId: 'example.health-check.health-notify',
      siteId,
      approvedGrants: ['health.ping'],
      actorId: 'a08-pg-test',
    })
    subscriptionId = subscription.id
  }, 240_000)

  afterAll(async () => {
    await payload?.db.destroy?.()
  }, 60_000)

  it('trigger → job → action → local notification, persisted end to end', async () => {
    const workflows = await createPayloadWorkflowService(payload)
    const fired = await workflows.fireEvent({
      event: 'example.health-check.checked',
      siteId,
      input: { note: 'pg chain', recipientMemberId: memberId },
      idempotencyKey: `pg-evt-${nonce}`,
    })
    expect(fired).toHaveLength(1)
    const run = fired[0]
    expect(run.status).toBe('queued')

    // The job leg is a real payload-jobs row for the run task.
    const jobs = await payload.find({
      collection: 'payload-jobs',
      where: { taskSlug: { equals: 'extension-workflow-run' } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(jobs.docs.some((job: any) => (job.input as any)?.runId === run.id)).toBe(true)

    await runTask(run.id)

    const fresh = await createPayloadWorkflowService(payload)
    const done = await fresh.getRun(run.id)
    expect(done?.status).toBe('completed')
    expect(done?.output).toEqual({ status: 'healthy', note: 'pg chain' })
    expect(done?.activityEventId).toBeTruthy()

    const events = await activityEvents()
    expect(events).toHaveLength(1)
    expect(String((events[0] as any).object?.runId)).toBe(run.id)

    const notifications = await payload.find({
      collection: 'notifications',
      where: { recipientMember: { equals: memberId } },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(notifications.docs).toHaveLength(1)
    expect((notifications.docs[0] as any).status).toBe('unread')

    // Replay through the real task handler: no second side effect.
    await runTask(run.id)
    expect(await activityEvents()).toHaveLength(1)
    const after = await fresh.getRun(run.id)
    expect(after?.status).toBe('completed')
  })

  it('the dispatch sweep fires a due schedule subscription exactly once', async () => {
    const workflows = await createPayloadWorkflowService(payload)
    const sweep = await workflows.subscribe({
      bindingId: 'example.health-check.health-sweep',
      siteId,
      approvedGrants: [],
      actorId: 'a08-pg-test',
    })
    // Make exactly ONE */15 boundary due, at any wall-clock time.
    //
    // A03-fix investigation (B06 §6): this test previously backdated
    // lastScheduledAt by a fixed 20 minutes across the 15-minute
    // cron. Whether that window contains one boundary or two depends
    // on the wall-clock phase — in the first five minutes of a
    // quarter-hour cell it contains two, and the second sweep then
    // legitimately fires the second boundary's run (each boundary
    // fires exactly once, idempotency-keyed by boundary; the product
    // was never wrong). The test was time-dependent, not the sweep.
    //
    // Deterministic replacement: anchor on the latest */15 boundary
    // at or before a captured `now` — the half-open interval
    // (now − 15 min, now] always contains exactly one — and backdate
    // lastScheduledAt to the boundary before it. Exactly that one
    // boundary is due, and the following boundary is strictly after
    // the captured `now` by construction.
    const anchoredNow = new Date()
    const dueBoundary = nextCronFire('*/15 * * * *', new Date(anchoredNow.getTime() - 15 * 60_000))
    expect(dueBoundary).not.toBeNull()
    await payload.update({
      collection: 'extension-workflow-subscriptions',
      id: sweep.id,
      data: {
        lastScheduledAt: new Date(dueBoundary!.getTime() - 15 * 60_000).toISOString(),
      } as never,
      overrideAccess: true,
    } as never)

    await (extensionWorkflowDispatchTask as any).handler({ req: { payload } })
    const runs = await workflows.listRuns({ subscriptionId: sweep.id })
    expect(runs).toHaveLength(1)
    expect(runs[0].triggerKind).toBe('schedule')
    expect(runs[0].idempotencyKey).toBe(`schedule:${sweep.id}:${dueBoundary!.toISOString()}`)

    await runTask(runs[0].id)
    const done = await workflows.getRun(runs[0].id)
    expect(done?.status).toBe('completed')
    expect(await activityEvents()).toHaveLength(2)

    // A second sweep inside the same interval fires nothing new.
    // The dispatch task handler always reads the wall clock, so this
    // sweep goes through the service with the anchored `now` — the
    // one variable this test must pin to state "inside the same
    // interval" at all. The product path is identical (the handler
    // itself is exactly `dispatchDue(new Date())` over these same
    // Payload stores, and the first sweep above went through it);
    // with the clock pinned, the next boundary is strictly after
    // `now` by construction, at every wall-clock phase.
    await workflows.dispatchDue(anchoredNow)
    expect(await workflows.listRuns({ subscriptionId: sweep.id })).toHaveLength(1)
  })

  it('revoking the subscription grants while queued cancels the run with no dispatch and no notification', async () => {
    const workflows = await createPayloadWorkflowService(payload)
    const run = await workflows.fire({
      subscriptionId,
      input: { note: 'revoked on pg' },
      idempotencyKey: `pg-revoke-${nonce}`,
      actorId: 'a08-pg-test',
    })
    await workflows.setSubscriptionGrants(subscriptionId, { by: 'a08-pg-test', grants: [] })
    await runTask(run.id)
    const after = await workflows.getRun(run.id)
    expect(after?.status).toBe('cancelled')
    expect(after?.errorCode).toBe('workflow.grant_revoked')
    expect(await activityEvents()).toHaveLength(2)
  })
})
