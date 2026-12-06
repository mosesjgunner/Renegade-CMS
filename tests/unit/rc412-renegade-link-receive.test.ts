import { generateKeyPairSync, randomUUID } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import {
  executeRenegadeDelivery,
  receiveSyndication,
  sendSyndication,
  signSyndicationRequest,
  SyndicationRejection,
} from '../../src/modules/network/renegade-link'

/**
 * RC4-12 (#70): receiver replay/rotation discipline and sender outbox
 * retry semantics, proven against an in-memory Payload double (the
 * withExecutionLock contract-test pattern). The two-database proof
 * lives in tests/integration/rc322-renegade-link.integration.test.ts.
 */

const pairA = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pairA2 = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pem = (key: typeof pairA.privateKey, kind: 'private' | 'public') =>
  key.export({ type: kind === 'private' ? 'pkcs8' : 'spki', format: 'pem' }).toString()
const privA = pem(pairA.privateKey, 'private')
const pubA = pem(pairA.publicKey, 'public')
const privA2 = pem(pairA2.privateKey, 'private')
const pubA2 = pem(pairA2.publicKey, 'public')

const ORIGIN_A = 'https://install-a.rc412.test'
const ORIGIN_B = 'https://install-b.rc412.test'
const ORIGIN_C = 'https://install-c.rc412.test'

type Doc = Record<string, unknown> & { id: string }

function makePayload(canonicalOrigin: string) {
  const store: Record<string, Doc[]> = {
    'renegade-peer-links': [],
    'syndicated-items': [],
    'renegade-deliveries': [],
    'network-audit-events': [],
  }
  let seq = 0
  const matches = (doc: Doc, where: Record<string, unknown> | undefined): boolean => {
    if (!where) return true
    if (Array.isArray(where.and)) return where.and.every((w) => matches(doc, w as never))
    return Object.entries(where).every(([field, cond]) => {
      const c = cond as { equals?: unknown }
      return c.equals === undefined || doc[field] === c.equals
    })
  }
  const payload = {
    store,
    jobs: { queue: async () => ({}) },
    findGlobal: async () => ({ canonicalOrigin }),
    find: async ({
      collection,
      where,
    }: {
      collection: string
      where?: Record<string, unknown>
    }) => ({
      docs: (store[collection] ?? []).filter((doc) => matches(doc, where)),
    }),
    findByID: async ({ collection, id }: { collection: string; id: string }) =>
      (store[collection] ?? []).find((doc) => doc.id === String(id)) ?? null,
    create: async ({ collection, data }: { collection: string; data: Record<string, unknown> }) => {
      const doc = { id: `doc-${++seq}`, ...data } as Doc
      ;(store[collection] ??= []).push(doc)
      return doc
    },
    update: async ({
      collection,
      id,
      data,
    }: {
      collection: string
      id: string
      data: Record<string, unknown>
    }) => {
      const doc = (store[collection] ?? []).find((entry) => entry.id === String(id))
      if (!doc) throw new Error('not found')
      Object.assign(doc, data)
      return doc
    },
  }
  return payload
}

function seedLink(payload: ReturnType<typeof makePayload>, extra: Record<string, unknown> = {}) {
  const link = {
    id: 'link-b-from-a',
    peerOrigin: ORIGIN_A,
    site: 'site-b1',
    peerPublicKey: pubA,
    state: 'active',
    ...extra,
  }
  payload.store['renegade-peer-links'].push(link as never)
  return link
}

let counter = 0
function deliver(
  payload: ReturnType<typeof makePayload>,
  overrides: Record<string, unknown> = {},
  signing: { key?: string; keyId?: string; recipient?: string } = {},
) {
  counter += 1
  const envelope = {
    protocol: 'renegade-link/2',
    kind: 'item',
    sourceOrigin: ORIGIN_A,
    recipientOrigin: ORIGIN_B,
    deliveryId: `delivery-${counter}`,
    sequence: counter,
    via: [ORIGIN_A],
    item: { id: 'post-1', kind: 'post', title: 'Hello', body: 'Body.' },
    ...overrides,
  }
  const rawBody = JSON.stringify(envelope)
  const { date, signature } = signSyndicationRequest(
    signing.key ?? privA,
    rawBody,
    signing.recipient ?? ORIGIN_B,
  )
  const headers = new Headers({
    'x-renegade-origin': ORIGIN_A,
    'x-renegade-date': date,
    'x-renegade-signature': signature,
    ...(signing.keyId ? { 'x-renegade-key-id': signing.keyId } : {}),
  })
  return receiveSyndication(payload as never, { headers, rawBody })
}

describe('rc412 renegade receiver: replay and ordering', () => {
  it('accepts an item and records sequence, delivery id, and provenance', async () => {
    const payload = makePayload(ORIGIN_B)
    seedLink(payload)
    const result = await deliver(payload, { sequence: 1, deliveryId: 'd-1' })
    expect(result.outcome).toBe('received')
    const item = payload.store['syndicated-items'][0]
    expect(item.lastSequence).toBe(1)
    expect(item.deliveryIds).toEqual(['d-1'])
    expect(item.provenanceOrigin).toBe(ORIGIN_A)
    expect(item.state).toBe('received')
  })

  it('rejects a duplicate deliveryId and a stale sequence', async () => {
    const payload = makePayload(ORIGIN_B)
    seedLink(payload)
    await deliver(payload, { sequence: 5, deliveryId: 'd-5' })
    await expect(deliver(payload, { sequence: 6, deliveryId: 'd-5' })).rejects.toMatchObject({
      status: 409,
    })
    await expect(deliver(payload, { sequence: 5, deliveryId: 'd-5b' })).rejects.toMatchObject({
      status: 409,
    })
    await expect(deliver(payload, { sequence: 3, deliveryId: 'd-3' })).rejects.toBeInstanceOf(
      SyndicationRejection,
    )
  })

  it('a replayed pre-withdraw envelope cannot resurrect a withdrawn item; a higher sequence can', async () => {
    const payload = makePayload(ORIGIN_B)
    seedLink(payload)
    await deliver(payload, { sequence: 1, deliveryId: 'd-1' })
    await deliver(payload, { kind: 'withdraw', sequence: 2, deliveryId: 'd-2' })
    expect(payload.store['syndicated-items'][0].state).toBe('withdrawn')
    await expect(deliver(payload, { sequence: 1, deliveryId: 'd-1-replay' })).rejects.toMatchObject(
      { status: 409 },
    )
    expect(payload.store['syndicated-items'][0].state).toBe('withdrawn')
    const resurrected = await deliver(payload, { sequence: 3, deliveryId: 'd-3' })
    expect(resurrected.outcome).toBe('updated')
    expect(payload.store['syndicated-items'][0].state).toBe('received')
  })

  it('rejects an envelope addressed to another install even when the key is trusted', async () => {
    const payload = makePayload(ORIGIN_B)
    seedLink(payload)
    await expect(
      deliver(payload, { recipientOrigin: ORIGIN_C }, { recipient: ORIGIN_C }),
    ).rejects.toMatchObject({ status: 401 })
    expect(payload.store['syndicated-items']).toHaveLength(0)
  })

  it('rejects a looping via chain (own origin present) with an audit event', async () => {
    const payload = makePayload(ORIGIN_B)
    seedLink(payload)
    await expect(deliver(payload, { via: [ORIGIN_A, ORIGIN_B] })).rejects.toMatchObject({
      status: 401,
    })
    const audits = payload.store['network-audit-events']
    expect(
      audits.some(
        (entry) =>
          entry.action === 'renegade.delivery_rejected' &&
          (entry.details as { reason?: string })?.reason === 'loop',
      ),
    ).toBe(true)
  })

  it('rejects a via chain longer than 3', async () => {
    const payload = makePayload(ORIGIN_B)
    seedLink(payload)
    await expect(
      deliver(payload, {
        via: [ORIGIN_A, 'https://x1.test', 'https://x2.test', 'https://x3.test'],
      }),
    ).rejects.toMatchObject({ status: 401 })
  })
})

describe('rc412 renegade receiver: key rotation', () => {
  it('the previous key verifies during the overlap (retiring) and fails after retirement', async () => {
    const payload = makePayload(ORIGIN_B)
    const link = seedLink(payload, {
      peerPublicKeys: [{ keyId: 'k2', publicKeyPem: pubA2, status: 'retiring' }],
    })
    const ok = await deliver(
      payload,
      { sequence: 1, deliveryId: 'rot-1' },
      { key: privA2, keyId: 'k2' },
    )
    expect(ok.outcome).toBe('received')
    ;(link as unknown as { peerPublicKeys: unknown }).peerPublicKeys = [
      { keyId: 'k2', publicKeyPem: pubA2, status: 'retired' },
    ]
    await expect(
      deliver(payload, { sequence: 2, deliveryId: 'rot-2' }, { key: privA2, keyId: 'k2' }),
    ).rejects.toMatchObject({ status: 401 })
  })

  it('an unknown key id is refused', async () => {
    const payload = makePayload(ORIGIN_B)
    seedLink(payload)
    await expect(deliver(payload, {}, { keyId: 'nope' })).rejects.toMatchObject({ status: 401 })
  })
})

describe('rc412 renegade sender: durable outbox', () => {
  it('sendSyndication writes a queued delivery record with sequence 1 and queues the task when no transport is given', async () => {
    const payload = makePayload(ORIGIN_A)
    payload.store['renegade-peer-links'].push({
      id: 'link-a-to-b',
      peerOrigin: ORIGIN_B,
      site: 'site-a',
      peerPublicKey: pubA,
      state: 'active',
    } as never)
    process.env.RENEGADE_LINK_PRIVATE_KEY_PEM = privA
    try {
      const result = await sendSyndication(payload as never, {
        linkId: 'link-a-to-b',
        kind: 'item',
        item: { id: 'post-9', kind: 'post', title: 'T', body: 'B' },
      })
      expect(result.outcome).toBe('queued')
      const records = payload.store['renegade-deliveries']
      expect(records).toHaveLength(1)
      expect(records[0].status).toBe('queued')
      expect((records[0].envelope as { sequence: number }).sequence).toBe(1)
      expect((records[0].envelope as { recipientOrigin: string }).recipientOrigin).toBe(ORIGIN_B)
    } finally {
      delete process.env.RENEGADE_LINK_PRIVATE_KEY_PEM
    }
  })

  it('outbox retry: transport fails twice, succeeds on the third attempt → delivered with attempts recorded', async () => {
    const payload = makePayload(ORIGIN_A)
    payload.store['renegade-peer-links'].push({
      id: 'link-a-to-b',
      peerOrigin: ORIGIN_B,
      site: 'site-a',
      peerPublicKey: pubA,
      state: 'active',
    } as never)
    process.env.RENEGADE_LINK_PRIVATE_KEY_PEM = privA
    try {
      await sendSyndication(payload as never, {
        linkId: 'link-a-to-b',
        kind: 'item',
        item: { id: 'post-10', kind: 'post', title: 'T', body: 'B' },
      })
      const recordId = payload.store['renegade-deliveries'][0].id
      let calls = 0
      const flaky = async () => {
        calls += 1
        if (calls < 3) return new Response('no', { status: 502 })
        return Response.json({ accepted: true, outcome: 'received' })
      }
      await expect(
        executeRenegadeDelivery(payload as never, recordId, flaky as never),
      ).rejects.toThrow(/502/)
      await expect(
        executeRenegadeDelivery(payload as never, recordId, flaky as never),
      ).rejects.toThrow(/502/)
      const done = await executeRenegadeDelivery(payload as never, recordId, flaky as never)
      expect(done.status).toBe('delivered')
      const record = payload.store['renegade-deliveries'][0]
      expect(record.attempts).toBe(3)
      expect(record.receipt).toEqual({ accepted: true, outcome: 'received' })
    } finally {
      delete process.env.RENEGADE_LINK_PRIVATE_KEY_PEM
    }
  })

  it('outbox: an always-failing transport lands failed (terminal) after 3 attempts', async () => {
    const payload = makePayload(ORIGIN_A)
    payload.store['renegade-peer-links'].push({
      id: 'link-a-to-b',
      peerOrigin: ORIGIN_B,
      site: 'site-a',
      peerPublicKey: pubA,
      state: 'active',
    } as never)
    process.env.RENEGADE_LINK_PRIVATE_KEY_PEM = privA
    try {
      await sendSyndication(payload as never, {
        linkId: 'link-a-to-b',
        kind: 'item',
        item: { id: 'post-11', kind: 'post', title: 'T', body: 'B' },
      })
      const recordId = payload.store['renegade-deliveries'][0].id
      const dead = async () => new Response('no', { status: 500 })
      await expect(
        executeRenegadeDelivery(payload as never, recordId, dead as never),
      ).rejects.toThrow()
      await expect(
        executeRenegadeDelivery(payload as never, recordId, dead as never),
      ).rejects.toThrow()
      const done = await executeRenegadeDelivery(payload as never, recordId, dead as never)
      expect(done.status).toBe('failed')
      expect(payload.store['renegade-deliveries'][0].status).toBe('failed')
      expect(payload.store['renegade-deliveries'][0].attempts).toBe(3)
    } finally {
      delete process.env.RENEGADE_LINK_PRIVATE_KEY_PEM
    }
  })

  it('delivery ids are unique UUIDs per send', async () => {
    const payload = makePayload(ORIGIN_A)
    payload.store['renegade-peer-links'].push({
      id: 'link-a-to-b',
      peerOrigin: ORIGIN_B,
      site: 'site-a',
      peerPublicKey: pubA,
      state: 'active',
    } as never)
    process.env.RENEGADE_LINK_PRIVATE_KEY_PEM = privA
    try {
      const one = await sendSyndication(payload as never, {
        linkId: 'link-a-to-b',
        kind: 'item',
        item: { id: 'post-12', kind: 'post', title: 'T', body: 'B' },
      })
      const two = await sendSyndication(payload as never, {
        linkId: 'link-a-to-b',
        kind: 'item',
        item: { id: 'post-12', kind: 'post', title: 'T2', body: 'B' },
      })
      expect(one.deliveryId).not.toBe(two.deliveryId)
      expect(one.deliveryId).toMatch(/^[0-9a-f-]{36}$/)
      expect(two.sequence).toBe(2)
      expect(randomUUID()).toBeTruthy()
    } finally {
      delete process.env.RENEGADE_LINK_PRIVATE_KEY_PEM
    }
  })
})
