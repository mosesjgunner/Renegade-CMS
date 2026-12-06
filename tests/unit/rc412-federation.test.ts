import { generateKeyPairSync, sign } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import {
  boundedActivity,
  SUPPORTED_INBOX_TYPES,
  verifyHttpSignature,
} from '../../src/modules/social/activitypub'
import { queueContentPublicationDeliveries } from '../../src/modules/network/service'
import { networkDeliveryTask } from '../../src/modules/network/tasks'

/**
 * RC4-12 (#69): inbox matrix additions, signature fail-closed,
 * unified block enforcement in the delivery task, and outbound
 * publication delivery — against in-memory Payload doubles.
 */

describe('rc412 activitypub: inbox matrix and signature honesty', () => {
  it('accepts Accept, Reject, and Update inbox activities', () => {
    for (const type of ['Accept', 'Reject', 'Update'])
      expect(
        boundedActivity(
          JSON.stringify({
            id: `https://remote.test/a/${type}`,
            type,
            actor: 'https://remote.test/a',
          }),
        ).type,
      ).toBe(type)
    expect(SUPPORTED_INBOX_TYPES).toContain('Accept')
  })

  it('verifyHttpSignature fails closed for non rsa-sha256 algorithms', () => {
    const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const text = '(request-target): post /inbox'
    const signature = sign('RSA-SHA256', Buffer.from(text), keys.privateKey).toString('base64')
    const publicPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    expect(() =>
      verifyHttpSignature({
        signingString: text,
        signature,
        publicKeyPem: publicPem,
        algorithm: 'hs2019',
      }),
    ).toThrow(/Unsupported federation signature algorithm/)
    expect(() =>
      verifyHttpSignature({
        signingString: text,
        signature,
        publicKeyPem: publicPem,
        algorithm: 'rsa-sha512',
      }),
    ).toThrow(/Unsupported federation signature algorithm/)
    expect(
      verifyHttpSignature({
        signingString: text,
        signature,
        publicKeyPem: publicPem,
        algorithm: 'rsa-sha256',
      }),
    ).toBe(true)
  })
})

type Doc = Record<string, unknown> & { id: string }

function deliveryPayloadDouble(decisions: Doc[]) {
  const delivery: Doc = {
    id: 'delivery-1',
    status: 'queued',
    target: 'https://peer.test/users/alice/inbox',
    envelope: { type: 'Create', actor: 'https://local.test/ap/actors/main' },
    idempotencyKey: 'k1',
  }
  const updates: Array<{ id: string; data: Record<string, unknown> }> = []
  const payload = {
    db: undefined,
    findByID: async () => delivery,
    findGlobal: async () => ({ remotePolicy: { default: 'allow' } }),
    find: async ({ collection }: { collection: string }) => {
      if (collection === 'network-access-decisions')
        return { docs: decisions, totalDocs: decisions.length }
      if (collection === 'remote-actors')
        return {
          docs: [
            {
              id: 'actor-1',
              canonicalId: 'https://peer.test/users/alice',
              profile: { inbox: 'https://peer.test/users/alice/inbox' },
            },
          ],
          totalDocs: 1,
        }
      return { docs: [], totalDocs: 0 }
    },
    update: async ({ id, data }: { id: string; data: Record<string, unknown> }) => {
      updates.push({ id, data })
      Object.assign(delivery, data)
      return delivery
    },
    create: async () => ({}),
  }
  return { payload, delivery, updates }
}

describe('rc412 network delivery task: unified block enforcement', () => {
  const handler = (
    networkDeliveryTask as unknown as {
      handler: (args: {
        input: { deliveryId: string }
        req: { payload: unknown }
      }) => Promise<unknown>
    }
  ).handler

  it('an actor-level block stops a queued delivery (previously origin-only)', async () => {
    const { payload, delivery } = deliveryPayloadDouble([
      { id: 'd1', subject: 'https://peer.test/users/alice', decision: 'block' } as Doc,
    ])
    await handler({ input: { deliveryId: 'delivery-1' }, req: { payload } })
    expect(delivery.status).toBe('blocked')
  })

  it('an origin-level block still stops a queued delivery', async () => {
    const { payload, delivery } = deliveryPayloadDouble([
      { id: 'd1', subject: 'https://peer.test', decision: 'block' } as Doc,
    ])
    await handler({ input: { deliveryId: 'delivery-1' }, req: { payload } })
    expect(delivery.status).toBe('blocked')
  })
})

describe('rc412 network service: outbound publication delivery', () => {
  it('queues one Create delivery per active inbound follower', async () => {
    const created: Array<Record<string, unknown>> = []
    const queuedJobs: Array<Record<string, unknown>> = []
    const follower = {
      id: 'actor-9',
      canonicalId: 'https://peer.test/users/bob',
      profile: { inbox: 'https://peer.test/users/bob/inbox' },
    }
    const payload = {
      find: async ({ collection }: { collection: string }) => {
        if (collection === 'network-relationships')
          return {
            docs: [
              { id: 'rel-1', remoteActor: follower },
              { id: 'rel-2', remoteActor: follower },
            ],
          }
        if (collection === 'remote-instances')
          return { docs: [{ id: 'instance-1', origin: 'https://peer.test' }] }
        if (collection === 'outbound-network-deliveries') return { docs: [] }
        return { docs: [] }
      },
      create: async ({
        collection,
        data,
      }: {
        collection: string
        data: Record<string, unknown>
      }) => {
        const doc = { id: `${collection}-1`, ...data }
        created.push(doc)
        return doc
      },
      jobs: {
        queue: async (job: Record<string, unknown>) => {
          queuedJobs.push(job)
          return {}
        },
      },
    }
    const queued = await queueContentPublicationDeliveries(payload as never, {
      localSubjectId: 'account-1',
      localActor: 'https://local.test/ap/actors/main',
      canonicalUrl: 'https://local.test/articles/hello',
      title: 'Hello',
      action: 'Create',
    })
    expect(queued).toBe(1)
    expect(created).toHaveLength(1)
    expect((created[0].envelope as { type: string }).type).toBe('Create')
    expect(queuedJobs).toHaveLength(1)
    expect(queuedJobs[0].task).toBe('network-delivery')
  })
})
