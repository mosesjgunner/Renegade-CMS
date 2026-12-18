import { describe, expect, it, vi } from 'vitest'

import {
  registerEngagementAdapter,
  type EngagementSendOutcome,
  type SocialEngagementAdapter,
} from '../../src/modules/social/engagement'
import {
  createSocialActionIntent,
  approveSocialActionIntent,
  executeSocialActionIntent,
  queueSocialActionIntent,
  reconcileSocialActionIntent,
} from '../../src/modules/social/action-intents'

/**
 * SOI-04 — the executor grows private replies and reactions
 * without weakening the A10 discipline:
 *   - a private reply executes only against a `direct`
 *     conversation, projects its outbound item with PRIVATE
 *     visibility, and is capability-gated on `replyPrivate`
 *     re-evaluated at send;
 *   - a public reply can never be aimed at a private
 *     conversation (and vice versa) — the mixup is refused at
 *     creation, not discovered at send;
 *   - `direct-message` cold outreach is refused at creation:
 *     intents answer existing conversations only;
 *   - a reaction confirms on the provider receipt, projects NO
 *     item, and still records outbound activity on the
 *     conversation;
 *   - an unknown private send quarantines and reconciles
 *     read-only through the private reconcile surface.
 */

type Doc = Record<string, any>

class FakePayload {
  stores = new Map<string, Map<string, Doc>>()
  private counter = 0
  jobs = { queue: vi.fn(async () => ({})) }

  store(collection: string) {
    if (!this.stores.has(collection)) this.stores.set(collection, new Map())
    return this.stores.get(collection)!
  }
  seed(collection: string, doc: Doc) {
    this.store(collection).set(String(doc.id), { ...doc })
    return doc
  }
  get(collection: string, id: string) {
    return this.store(collection).get(String(id))
  }
  async findByID({ collection, id }: any) {
    return this.store(collection).get(String(id)) ?? null
  }
  async find({ collection, where, limit }: any) {
    let docs = [...this.store(collection).values()]
    const clauses = where ? Object.entries(where) : []
    for (const [field, condition] of clauses) {
      const equals = (condition as any)?.equals
      if (equals !== undefined) docs = docs.filter((doc) => String(doc[field]) === String(equals))
    }
    return { docs: docs.slice(0, limit ?? 10) }
  }
  async create({ collection, data }: any) {
    const id = `${collection}-${++this.counter}`
    const doc = { id, ...data }
    this.store(collection).set(id, doc)
    return doc
  }
  async update({ collection, id, data }: any) {
    const existing = this.store(collection).get(String(id))
    if (!existing) throw new Error(`missing ${collection} ${id}`)
    const updated = { ...existing, ...data }
    this.store(collection).set(String(id), updated)
    return updated
  }
}

let privateOutcome: EngagementSendOutcome = { kind: 'confirmed', remoteId: 'dm-remote-1' }
let reactOutcome: EngagementSendOutcome = { kind: 'confirmed', remoteId: 'item-1' }
let privateReconcile: EngagementSendOutcome = { kind: 'unknown', message: 'not visible' }
let privateCalls = 0
let reactCalls = 0

const stubAdapter: SocialEngagementAdapter = {
  network: 'discord',
  async replyPublic() {
    return { kind: 'unsupported', reason: 'not used in this suite' }
  },
  async moderate() {
    return { kind: 'unsupported', reason: 'not used in this suite' }
  },
  async reconcileReply() {
    return { kind: 'unknown', message: 'not used in this suite' }
  },
  async replyPrivate() {
    privateCalls += 1
    return privateOutcome
  },
  async reconcilePrivateReply() {
    return privateReconcile
  },
  async react() {
    reactCalls += 1
    return reactOutcome
  },
}
registerEngagementAdapter(stubAdapter)

function harness(
  grants: Record<string, boolean> = { replyPrivate: true, replyPublic: true },
  channelType: 'direct' | 'public-comment' = 'direct',
) {
  const payload = new FakePayload()
  payload.seed('social-accounts', {
    id: 'acc-1',
    site: 'site-1',
    network: 'discord',
    externalAccountId: '900',
    handle: 'renegade',
    connectionReference: null,
    credentialHealth: 'healthy',
    credentialExpiresAt: null,
    capabilities: { inboundGrants: grants, inboundOperatorPermitted: {} },
    transportBudget: {},
  })
  payload.seed('social-conversations', {
    id: 'conv-1',
    site: 'site-1',
    account: 'acc-1',
    canonicalKey: `acc-1:${channelType}:thread-1`,
    channelType,
    threadRemoteId: 'thread-1',
    status: 'open',
    version: 1,
  })
  payload.seed('social-interaction-items', {
    id: 'item-1',
    site: 'site-1',
    account: 'acc-1',
    conversation: 'conv-1',
    canonicalKey: 'acc-1:item-1',
    direction: 'inbound',
    remoteId: 'item-1',
    body: 'question?',
    deleted: false,
    version: 1,
    remoteAt: '2026-12-18T10:00:00.000Z',
  })
  return { payload: payload as never, fake: payload }
}

async function approved(
  h: ReturnType<typeof harness>,
  input: Parameters<typeof createSocialActionIntent>[1],
) {
  const intent: any = await createSocialActionIntent(h.payload, input)
  await approveSocialActionIntent(h.payload, intent.id, 'user-1')
  await queueSocialActionIntent(h.payload, intent.id)
  return h.fake.get('social-action-intents', intent.id)!
}

describe('SOI-04 private replies', () => {
  it('executes a private reply and projects the outbound item as private', async () => {
    privateOutcome = { kind: 'confirmed', remoteId: 'dm-remote-1' }
    privateCalls = 0
    const h = harness()
    const intent = await approved(h, {
      accountId: 'acc-1',
      conversationId: 'conv-1',
      operation: 'reply-private',
      targetItemId: 'item-1',
      body: 'Private answer',
      actorId: 'user-1',
    })
    const result = await executeSocialActionIntent(h.payload, intent.id, { workerId: 'w1' })
    expect(result).toMatchObject({ status: 'confirmed', remoteId: 'dm-remote-1' })
    const outbound = [...h.fake.store('social-interaction-items').values()].filter(
      (doc) => doc.direction === 'outbound',
    )
    expect(outbound).toHaveLength(1)
    expect(outbound[0]).toMatchObject({ visibility: 'private', body: 'Private answer' })
    expect(privateCalls).toBe(1)
  })

  it('refuses a private reply aimed at a public conversation at creation', async () => {
    const h = harness({ replyPrivate: true }, 'public-comment')
    await expect(
      createSocialActionIntent(h.payload, {
        accountId: 'acc-1',
        conversationId: 'conv-1',
        operation: 'reply-private',
        targetItemId: 'item-1',
        body: 'wrong channel',
        actorId: 'user-1',
      }),
    ).rejects.toThrow(/direct/)
  })

  it('refuses a public reply aimed at a private conversation at creation', async () => {
    const h = harness()
    await expect(
      createSocialActionIntent(h.payload, {
        accountId: 'acc-1',
        conversationId: 'conv-1',
        operation: 'reply-public',
        targetItemId: 'item-1',
        body: 'wrong channel',
        actorId: 'user-1',
      }),
    ).rejects.toThrow(/reply-private/)
  })

  it('refuses cold direct-message outreach at creation', async () => {
    const h = harness()
    await expect(
      createSocialActionIntent(h.payload, {
        accountId: 'acc-1',
        conversationId: 'conv-1',
        operation: 'direct-message',
        targetItemId: 'item-1',
        body: 'cold outreach',
        actorId: 'user-1',
      }),
    ).rejects.toThrow(/never an intent/)
  })

  it('blocks the private send when replyPrivate is not granted at send time', async () => {
    privateCalls = 0
    const h = harness({ replyPublic: true }) // replyPrivate NOT granted
    const intent = await approved(h, {
      accountId: 'acc-1',
      conversationId: 'conv-1',
      operation: 'reply-private',
      targetItemId: 'item-1',
      body: 'Private answer',
      actorId: 'user-1',
    })
    const result = await executeSocialActionIntent(h.payload, intent.id, { workerId: 'w1' })
    expect(result.status).toBe('failed')
    expect(h.fake.get('social-action-intents', intent.id)?.receipt?.kind).toBe('capability-blocked')
    expect(privateCalls).toBe(0)
  })

  it('quarantines an unknown private send and reconciles it read-only', async () => {
    privateOutcome = { kind: 'unknown', message: 'response lost' }
    privateReconcile = { kind: 'confirmed', remoteId: 'dm-remote-9' }
    const h = harness()
    const intent = await approved(h, {
      accountId: 'acc-1',
      conversationId: 'conv-1',
      operation: 'reply-private',
      targetItemId: 'item-1',
      body: 'Private answer',
      actorId: 'user-1',
    })
    const first = await executeSocialActionIntent(h.payload, intent.id, { workerId: 'w1' })
    expect(first.status).toBe('unknown')
    const settled = await reconcileSocialActionIntent(h.payload, intent.id)
    expect(settled).toMatchObject({ status: 'confirmed', remoteId: 'dm-remote-9' })
    const outbound = [...h.fake.store('social-interaction-items').values()].filter(
      (doc) => doc.direction === 'outbound',
    )
    expect(outbound).toHaveLength(1)
    expect(outbound[0]).toMatchObject({ visibility: 'private', remoteId: 'dm-remote-9' })
  })
})

describe('SOI-04 reactions', () => {
  it('confirms a reaction, projects no item, and records outbound activity', async () => {
    reactOutcome = { kind: 'confirmed', remoteId: 'item-1' }
    reactCalls = 0
    const h = harness({ replyPublic: true }, 'public-comment')
    const intent = await approved(h, {
      accountId: 'acc-1',
      conversationId: 'conv-1',
      operation: 'react',
      targetItemId: 'item-1',
      reaction: '🔥',
      actorId: 'user-1',
    })
    const result = await executeSocialActionIntent(h.payload, intent.id, { workerId: 'w1' })
    expect(result).toMatchObject({ status: 'confirmed' })
    expect(reactCalls).toBe(1)
    const outbound = [...h.fake.store('social-interaction-items').values()].filter(
      (doc) => doc.direction === 'outbound',
    )
    expect(outbound).toHaveLength(0)
    expect(h.fake.get('social-conversations', 'conv-1')).toMatchObject({ version: 2 })
  })

  it('requires the reaction value at creation', async () => {
    const h = harness({ replyPublic: true }, 'public-comment')
    await expect(
      createSocialActionIntent(h.payload, {
        accountId: 'acc-1',
        conversationId: 'conv-1',
        operation: 'react',
        targetItemId: 'item-1',
        actorId: 'user-1',
      }),
    ).rejects.toThrow(/reaction/)
  })
})
