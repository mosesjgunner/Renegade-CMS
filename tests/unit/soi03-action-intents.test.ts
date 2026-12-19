import { describe, expect, it, vi } from 'vitest'

import {
  registerEngagementAdapter,
  type EngagementSendOutcome,
  type SocialEngagementAdapter,
} from '../../src/modules/social/engagement'
import {
  approveSocialActionIntent,
  cancelSocialActionIntent,
  completeSocialActionIntentManually,
  createSocialActionIntent,
  executeSocialActionIntent,
  handoffSocialActionIntent,
  queueSocialActionIntent,
  reconcileSocialActionIntent,
} from '../../src/modules/social/action-intents'

/**
 * SOI-03 — action-intent executor state machine (A10, A12).
 *
 * Proven against an in-memory Payload with a stub engagement
 * adapter: approval binds the conversation version (CAS), the
 * capability snapshot is re-evaluated at send, confirmed sends
 * project exactly one outbound item, unknown outcomes quarantine
 * and can never be resent by re-execution, manual completion is
 * operator-reported and never provider-confirmed, and a live
 * send lease blocks a second claimant while an expired lease
 * quarantines instead of resending.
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

let sendOutcome: EngagementSendOutcome = { kind: 'confirmed', remoteId: 'remote-reply-1' }
let reconcileOutcome: EngagementSendOutcome = { kind: 'unknown', message: 'not visible' }
let sendCalls = 0

const stubAdapter: SocialEngagementAdapter = {
  network: 'bluesky',
  async replyPublic() {
    sendCalls += 1
    return sendOutcome
  },
  async moderate() {
    sendCalls += 1
    return sendOutcome
  },
  async reconcileReply() {
    return reconcileOutcome
  },
}
registerEngagementAdapter(stubAdapter)

function harness(grants: Record<string, boolean> = { replyPublic: true, moderate: true }) {
  const payload = new FakePayload()
  const account = payload.seed('social-accounts', {
    id: 'acc-1',
    site: 'site-1',
    network: 'bluesky',
    externalAccountId: 'did:plc:own',
    handle: 'renegade.bsky.social',
    connectionReference: null,
    credentialHealth: 'healthy',
    credentialExpiresAt: null,
    capabilities: { inboundGrants: grants, inboundOperatorPermitted: {} },
    transportBudget: {},
  })
  const conversation = payload.seed('social-conversations', {
    id: 'conv-1',
    site: 'site-1',
    account: 'acc-1',
    canonicalKey: 'acc-1:public-comment:thread-1',
    channelType: 'public-comment',
    threadRemoteId: 'thread-1',
    status: 'open',
    version: 1,
  })
  const item = payload.seed('social-interaction-items', {
    id: 'item-1',
    site: 'site-1',
    account: 'acc-1',
    conversation: 'conv-1',
    canonicalKey: 'acc-1:item-1',
    direction: 'inbound',
    remoteId: 'item-1',
    body: 'Great show',
    deleted: false,
    version: 1,
    remoteAt: '2026-12-17T10:00:00.000Z',
  })
  return { payload: payload as never, fake: payload, account, conversation, item }
}

async function approvedIntent(h: ReturnType<typeof harness>, body = 'Thanks for listening!') {
  const intent: any = await createSocialActionIntent(h.payload, {
    accountId: 'acc-1',
    conversationId: 'conv-1',
    operation: 'reply-public',
    targetItemId: 'item-1',
    body,
    actorId: 'user-1',
  })
  await approveSocialActionIntent(h.payload, intent.id, 'user-1')
  await queueSocialActionIntent(h.payload, intent.id)
  return h.fake.get('social-action-intents', intent.id)!
}

describe('action intent lifecycle', () => {
  it('confirms a send once, projects one outbound item, and never double-sends', async () => {
    sendOutcome = { kind: 'confirmed', remoteId: 'remote-reply-1', remoteUrl: 'https://bsky.app/x' }
    sendCalls = 0
    const h = harness()
    const intent = await approvedIntent(h)
    const result = await executeSocialActionIntent(h.payload, intent.id, { workerId: 'w1' })
    expect(result).toMatchObject({ status: 'confirmed', remoteId: 'remote-reply-1' })
    const settled = h.fake.get('social-action-intents', intent.id)
    expect(settled).toMatchObject({ state: 'confirmed', completionKind: 'provider-confirmed' })
    const outbound = [...h.fake.store('social-interaction-items').values()].filter(
      (doc) => doc.direction === 'outbound',
    )
    expect(outbound).toHaveLength(1)
    expect(outbound[0]).toMatchObject({ remoteId: 'remote-reply-1', body: 'Thanks for listening!' })
    expect(h.fake.get('social-conversations', 'conv-1')).toMatchObject({ version: 2 })

    const again = await executeSocialActionIntent(h.payload, intent.id, { workerId: 'w1' })
    expect(again).toMatchObject({ status: 'confirmed', note: 'terminal-noop' })
    expect(sendCalls).toBe(1)
  })

  it('returns the intent to draft when the conversation moved since approval (CAS)', async () => {
    sendCalls = 0
    const h = harness()
    const intent = await approvedIntent(h)
    // A new inbound item lands between approval and execution.
    h.fake.seed('social-conversations', { ...h.conversation, version: 2 })
    const result = await executeSocialActionIntent(h.payload, intent.id, { workerId: 'w1' })
    expect(result).toMatchObject({ status: 'draft', note: 'version-conflict-reapproval-required' })
    expect(h.fake.get('social-action-intents', intent.id)?.state).toBe('draft')
    expect(sendCalls).toBe(0)
  })

  it('blocks the send when the capability is not effective at send time', async () => {
    sendCalls = 0
    const h = harness({}) // no inbound grants recorded
    const intent = await approvedIntent(h)
    const result = await executeSocialActionIntent(h.payload, intent.id, { workerId: 'w1' })
    expect(result.status).toBe('failed')
    const settled = h.fake.get('social-action-intents', intent.id)
    expect(settled?.state).toBe('failed')
    expect(settled?.receipt?.kind).toBe('capability-blocked')
    expect(sendCalls).toBe(0)
  })

  it('quarantines an unknown outcome; re-execution cannot resend; reconciliation settles it', async () => {
    sendOutcome = { kind: 'unknown', message: 'response lost' }
    sendCalls = 0
    const h = harness()
    const intent = await approvedIntent(h)
    await expect(
      executeSocialActionIntent(h.payload, intent.id, { workerId: 'w1' }),
    ).resolves.toMatchObject({ status: 'unknown' })
    const again = await executeSocialActionIntent(h.payload, intent.id, { workerId: 'w1' })
    expect(again.note).toContain('quarantined')
    expect(sendCalls).toBe(1)

    reconcileOutcome = { kind: 'confirmed', remoteId: 'remote-reply-9' }
    const settled = await reconcileSocialActionIntent(h.payload, intent.id)
    expect(settled).toMatchObject({ status: 'confirmed', remoteId: 'remote-reply-9' })
    expect(h.fake.get('social-action-intents', intent.id)).toMatchObject({
      state: 'confirmed',
      completionKind: 'provider-confirmed',
    })
  })

  it('manual completion is operator-reported and never provider-confirmed', async () => {
    sendOutcome = { kind: 'unknown', message: 'response lost' }
    const h = harness()
    const intent = await approvedIntent(h)
    await executeSocialActionIntent(h.payload, intent.id, { workerId: 'w1' })
    await handoffSocialActionIntent(h.payload, intent.id, {
      actorId: 'user-1',
      note: 'Will post natively.',
    })
    const completed: any = await completeSocialActionIntentManually(h.payload, intent.id, {
      actorId: 'user-1',
      note: 'Posted from the native app.',
      remoteId: 'native-1',
    })
    expect(completed.state).toBe('manual-handoff')
    expect(completed.completionKind).toBe('operator-reported')
    expect(completed.receipt?.kind).toBe('operator-reported')
    const outbound = [...h.fake.store('social-interaction-items').values()].filter(
      (doc) => doc.direction === 'outbound',
    )
    expect(outbound).toHaveLength(1)
    expect(outbound[0].receipt?.completionKind).toBe('operator-reported')
  })

  it('honors a live send lease and quarantines an expired one instead of resending', async () => {
    sendCalls = 0
    const h = harness()
    const intent = await approvedIntent(h)
    const now = new Date('2026-12-17T12:00:00.000Z')
    h.fake.seed('social-action-intents', {
      ...h.fake.get('social-action-intents', intent.id),
      state: 'sending',
      attempts: [
        {
          kind: 'claim',
          leaseOwner: 'other-worker',
          leaseUntil: '2026-12-17T12:01:00.000Z',
          at: '2026-12-17T11:59:30.000Z',
        },
      ],
    })
    await expect(
      executeSocialActionIntent(h.payload, intent.id, { workerId: 'w2', now }),
    ).resolves.toMatchObject({ status: 'sending', note: 'leased' })
    expect(sendCalls).toBe(0)

    h.fake.seed('social-action-intents', {
      ...h.fake.get('social-action-intents', intent.id),
      attempts: [
        {
          kind: 'claim',
          leaseOwner: 'dead-worker',
          leaseUntil: '2026-12-17T11:00:00.000Z',
          at: '2026-12-17T10:58:00.000Z',
        },
      ],
    })
    await expect(
      executeSocialActionIntent(h.payload, intent.id, { workerId: 'w2', now }),
    ).resolves.toMatchObject({ status: 'unknown', note: 'lease-expired-quarantined' })
    expect(sendCalls).toBe(0)
  })

  it('settles a confirmed moderation on the target item', async () => {
    sendOutcome = { kind: 'confirmed', remoteId: 'item-1' }
    const h = harness()
    const intent: any = await createSocialActionIntent(h.payload, {
      accountId: 'acc-1',
      conversationId: 'conv-1',
      operation: 'moderate-delete',
      targetItemId: 'item-1',
      actorId: 'user-1',
    })
    await approveSocialActionIntent(h.payload, intent.id, 'user-1')
    await queueSocialActionIntent(h.payload, intent.id)
    await expect(
      executeSocialActionIntent(h.payload, intent.id, { workerId: 'w1' }),
    ).resolves.toMatchObject({ status: 'confirmed' })
    expect(h.fake.get('social-interaction-items', 'item-1')).toMatchObject({
      moderationState: 'removed',
      deleted: true,
      body: '',
    })
  })

  it('refuses out-of-tranche operations and supports cancel from draft', async () => {
    const h = harness()
    // SOI-04 update: `reply-private` is supported now (against
    // direct conversations); cold `direct-message` outreach is
    // the operation that stays refused at creation.
    await expect(
      createSocialActionIntent(h.payload, {
        accountId: 'acc-1',
        conversationId: 'conv-1',
        operation: 'direct-message',
        targetItemId: 'item-1',
        body: 'dm',
        actorId: 'user-1',
      }),
    ).rejects.toThrow(/never an intent/)
    const intent: any = await createSocialActionIntent(h.payload, {
      accountId: 'acc-1',
      conversationId: 'conv-1',
      operation: 'reply-public',
      targetItemId: 'item-1',
      body: 'hi',
      actorId: 'user-1',
    })
    const canceled: any = await cancelSocialActionIntent(h.payload, intent.id, 'user-1')
    expect(canceled.state).toBe('canceled')
  })
})
