/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { ensureRenegadePartyDemo, type DemoEnvironment } from '../helpers/renegadeparty-demo'
import { audienceDigest } from '../../src/modules/audience/contracts'
import { emailDeliveryTask } from '../../src/modules/audience/tasks'
import { resetLocalMailSink } from '../../src/modules/email/delivery'

describe('HARD-03 email deliverySafety enforcement (RC4-07 req 8)', () => {
  let payload: Payload
  let demo: DemoEnvironment

  async function makeSubscriber(email: string) {
    return payload.create({
      collection: 'subscribers',
      data: {
        site: demo.siteId,
        email,
        emailHash: audienceDigest(email),
        status: 'active',
      },
      overrideAccess: true,
    } as never) as Promise<any>
  }

  async function makeMessage(kind: string) {
    return payload.create({
      collection: 'email-messages',
      data: {
        site: demo.siteId,
        subject: `hard03 ${kind} ${randomUUID()}`,
        kind,
        status: 'draft',
        blocks: [{ type: 'text', text: 'Hello from HARD-03.' }],
      },
      overrideAccess: true,
    } as never) as Promise<any>
  }

  async function makeDelivery(input: {
    message: any
    subscriber: any
    email: string
    kind: string
    status?: string
    acceptedAt?: string
  }) {
    return payload.create({
      collection: 'email-deliveries',
      data: {
        message: input.message.id,
        subscriber: input.subscriber.id,
        recipientEmail: input.email,
        idempotencyKey: `hard03-${randomUUID()}`,
        status: input.status ?? 'queued',
        acceptedAt: input.acceptedAt,
        messageSnapshot: {
          kind: input.kind,
          subject: 'HARD-03 delivery',
          blocks: [{ type: 'text', text: 'Hello from HARD-03.' }],
        },
      },
      overrideAccess: true,
    } as never) as Promise<any>
  }

  async function runDelivery(deliveryId: string) {
    await (emailDeliveryTask.handler as any)({
      input: { deliveryId },
      req: { payload },
    })
    return payload.findByID({
      collection: 'email-deliveries',
      id: deliveryId,
      depth: 0,
      overrideAccess: true,
    } as never) as Promise<any>
  }

  beforeAll(async () => {
    process.env.EMAIL_MODE = 'development'
    payload = await getPayload({ config })
    demo = await ensureRenegadePartyDemo(payload)
    resetLocalMailSink()
  })

  it('defers a marketing delivery once the subscriber reaches the daily cap', async () => {
    const email = `hard03-capped-${randomUUID()}@example.test`
    const subscriber = await makeSubscriber(email)
    const message = await makeMessage('bulk')
    const now = new Date().toISOString()
    for (let i = 0; i < 4; i++) {
      await makeDelivery({
        message,
        subscriber,
        email,
        kind: 'bulk',
        status: 'accepted',
        acceptedAt: now,
      })
    }
    const queued = await makeDelivery({ message, subscriber, email, kind: 'bulk' })
    const after = await runDelivery(String(queued.id))
    expect(after.status).toBe('queued')
    expect(after.outcome?.code).toBe('frequency-capped')
    expect(after.outcome?.cap).toBe(4)
    expect(after.outcome?.sentInWindow).toBe(4)
    expect(Date.parse(after.nextAttemptAt)).toBeGreaterThan(Date.now())
    expect(after.providerMessageId ?? null).toBeNull()
  })

  it('sends a marketing delivery when the subscriber is under the cap', async () => {
    const email = `hard03-under-${randomUUID()}@example.test`
    const subscriber = await makeSubscriber(email)
    const message = await makeMessage('bulk')
    const queued = await makeDelivery({ message, subscriber, email, kind: 'bulk' })
    const after = await runDelivery(String(queued.id))
    expect(after.status).toBe('accepted')
    expect(after.providerMessageId).toBeTruthy()
  })

  it('blocks a transactional delivery to a hard-bounced address on address health', async () => {
    const email = `hard03-bounced-${randomUUID()}@example.test`
    const subscriber = await makeSubscriber(email)
    await payload.create({
      collection: 'suppressions',
      data: {
        site: demo.siteId,
        emailHash: audienceDigest(email),
        reason: 'bounce',
        source: 'hard03-test',
        occurredAt: new Date().toISOString(),
      },
      overrideAccess: true,
    } as never)
    const message = await makeMessage('transactional')
    const queued = await makeDelivery({
      message,
      subscriber,
      email,
      kind: 'transactional',
    })
    const after = await runDelivery(String(queued.id))
    expect(after.status).toBe('cancelled')
    expect(after.outcome?.code).toBe('address-unhealthy')
  })
})
