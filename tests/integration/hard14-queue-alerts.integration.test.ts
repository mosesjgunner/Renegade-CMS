import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getPayload, type Payload } from 'payload'
import config from '../../src/payload.config'
import { localMailSinkReceipts, resetLocalMailSink } from '../../src/modules/email/delivery'
import { deliverQueueAlerts } from '../../src/modules/operations/queue-alerts'

/**
 * HARD-14 / HC-139 integration: queue-alert delivery rides the
 * messaging gate end to end on the acceptance database.
 *
 * Leg 1 (gate open): a fabricated escalation in the real samples
 * table produces one `admin-alert` intent, dispatched through the
 * shipped outbox into the development-capture sink. A repeat pass
 * over the same history sends nothing twice (idempotent intent +
 * terminal dispatch state).
 *
 * Leg 2 (gate halted): a fresh escalation under MESSAGING_HALT=true
 * still records its intent, but adapter selection resolves to the
 * disabled adapter — the sink stays empty and the intent's recorded
 * outcome names the disabled provider. The gate, not the alert code,
 * makes that decision.
 *
 * Assertions are scoped to this test's queue: the samples table is
 * shared acceptance state and other suites' rows are not this
 * test's business.
 */
let payload: Payload
const QUEUE = 'hard14-alerts'
const OPERATOR = 'operator@hard14.test'
const createdSampleIds: string[] = []
let sampleClock = 0

async function addSample(pending: number, queue = QUEUE): Promise<{ sampledAt: string }> {
  const sampledAt = new Date(++sampleClock).toISOString()
  const doc = (await payload.create({
    collection: 'operations-queue-samples',
    data: { sampledAt, queue, pending, cap: 100 },
    overrideAccess: true,
  } as never)) as unknown as { id: string }
  createdSampleIds.push(String(doc.id))
  return { sampledAt }
}

const myReceipts = () =>
  localMailSinkReceipts().filter(
    (receipt) => receipt.to === OPERATOR && receipt.subject.includes(QUEUE),
  )

beforeAll(async () => {
  if (!new URL(process.env.DATABASE_URL!).pathname.endsWith('_release_acceptance'))
    throw new Error('Disposable acceptance database required')
  payload = await getPayload({ config })
  vi.stubEnv('EMAIL_MODE', 'development')
  vi.stubEnv('EMAIL_FROM', 'Renegade <mail@renegade.test>')
  vi.stubEnv('OPERATIONS_ALERT_EMAIL', OPERATOR)
  vi.stubEnv('JOBS_QUEUE_CAP_HARD14_ALERTS', '100')
  resetLocalMailSink()
  // The alert pass sees the globally newest sampler batch, not the newest
  // row for this one queue. Anchor after any earlier suite's rows, then
  // advance a local clock so an unrelated sample cannot hide this fixture.
  const latest = await payload.find({
    collection: 'operations-queue-samples',
    sort: '-sampledAt',
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  sampleClock = Math.max(Date.now(), Date.parse(latest.docs[0]?.sampledAt ?? '') || 0)
  await addSample(0, 'hard14-peer')
})

afterAll(async () => {
  for (const id of createdSampleIds) {
    await payload
      .delete({ collection: 'operations-queue-samples', id, overrideAccess: true } as never)
      .catch(() => undefined)
  }
  vi.unstubAllEnvs()
})

describe('HARD-14 queue-alert delivery (HC-139)', () => {
  it('delivers an escalation through the gate, once', async () => {
    await addSample(85)
    await addSample(100)
    const summary = await deliverQueueAlerts(payload as never, new Date(sampleClock))
    expect(summary.outcomes).toContainEqual({ queue: QUEUE, to: 'at-cap', outcome: 'accepted' })
    expect(myReceipts()).toHaveLength(1)
    expect(myReceipts()[0].subject).toContain('at-cap')

    const again = await deliverQueueAlerts(payload as never, new Date(sampleClock))
    expect(again.outcomes).toContainEqual({ queue: QUEUE, to: 'at-cap', outcome: 'skipped' })
    expect(myReceipts()).toHaveLength(1)
  })

  it('under MESSAGING_HALT the intent is recorded and the gate blocks the handoff', async () => {
    await addSample(5)
    const { sampledAt } = await addSample(100)
    vi.stubEnv('MESSAGING_HALT', 'true')
    let outcomes: { queue: string; to: string; outcome: string }[] = []
    try {
      const summary = await deliverQueueAlerts(payload as never, new Date(sampleClock))
      expect(summary.halted).toBe(true)
      outcomes = summary.outcomes
    } finally {
      vi.stubEnv('MESSAGING_HALT', 'false')
    }
    expect(outcomes).toContainEqual({ queue: QUEUE, to: 'at-cap', outcome: 'rejected' })
    // No new mail for this queue reached the sink during the halted leg.
    expect(myReceipts()).toHaveLength(1)
    // The halted intent is durable, with the gate's outcome recorded.
    const intents = await payload.find({
      collection: 'email-intents',
      where: {
        idempotencyKey: { equals: `queue-alert:${QUEUE}:at-cap:${sampledAt}` },
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    const halted = intents.docs[0] as unknown as Record<string, unknown> | undefined
    expect(halted).toBeDefined()
    expect(halted?.purpose).toBe('admin-alert')
    expect(halted?.provider).toBe('disabled')
    expect(halted?.submission).toBe('rejected')
  })
})
