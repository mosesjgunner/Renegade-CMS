/* eslint-disable @typescript-eslint/no-explicit-any */
// RC3-22 — #70 Renegade-to-Renegade syndication proof.
//
// Two real Payload instances on two real databases in one process.
// Install B is the default-config instance (DATABASE_URL). Install A is
// a second instance whose database adapter points at its own database,
// created and migrated by this fixture. Each install holds a peer-link
// record created out of band (origin + public key, bound to one site),
// exactly as two operators would after exchanging keys by hand.
//
// The only stub is transport: A's signed HTTP request is handed to B's
// real route handler in-process instead of crossing a network — the
// RC3-01 standard. Everything else is real: A's signing key, B's stored
// peer key, signature verification, link state, site binding, and every
// Payload write on both sides, asserted from persisted state.

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { postgresAdapter } from '@payloadcms/db-postgres'
import { Client } from 'pg'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { migrations } from '../../src/migrations'
import {
  executeRenegadeDelivery,
  listSyndicatedItems,
  receiveSyndication,
  revokePeerLink,
  sendSyndication,
  signSyndicationRequest,
} from '../../src/modules/network/renegade-link'
import { POST as syndicateRoute } from '../../src/app/(frontend)/api/network/renegade/syndicate/route'

const suffix = randomUUID().slice(0, 8)
const ORIGIN_A = `https://install-a-${suffix}.rc322.test`
const ORIGIN_B = `https://install-b-${suffix}.rc322.test`
const ORIGIN_C = `https://install-c-${suffix}.rc322.test`

const keyPairA = generateKeyPairSync('rsa', { modulusLength: 2048 })
const keyPairB = generateKeyPairSync('rsa', { modulusLength: 2048 })
const keyPairC = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pem = (key: any, kind: 'private' | 'public') =>
  key.export({ type: kind === 'private' ? 'pkcs8' : 'spki', format: 'pem' }).toString()

const baseDbUrl = process.env.DATABASE_URL ?? ''
const peerDbUrl = (() => {
  const url = new URL(baseDbUrl)
  url.pathname = '/rc322_peer_acceptance'
  return url.toString()
})()

let payloadA: Payload
let payloadB: Payload
let siteA: any
let siteB1: any
let siteB2: any
let linkOnA: any
let linkOnB: any
let transportCalls = 0
let priorCanonicalOriginB: string | undefined

const transport = async (url: string, init: RequestInit) => {
  transportCalls += 1
  return syndicateRoute(new Request(url, init))
}

const item = { id: 'post-1', kind: 'post' as const, title: 'Hello from A', body: 'First item.' }

async function makeSite(payload: Payload, label: string) {
  return payload.create({
    collection: 'sites',
    data: {
      name: `RC322 ${label}`,
      slug: `rc322-${label}-${suffix}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: ['thumbs_up', 'heart', 'insightful', 'applause'],
    },
    overrideAccess: true,
  } as never)
}

async function itemsOnB() {
  return (
    await payloadB.find({
      collection: 'syndicated-items',
      where: { dedupeKey: { equals: `${ORIGIN_A}|post-1` } },
      depth: 0,
      overrideAccess: true,
    })
  ).docs as any[]
}

describe('renegade-to-renegade syndication (RC3-22)', () => {
  beforeAll(async () => {
    // Install A's private database: created and migrated by this fixture.
    const admin = new Client({
      connectionString: (() => {
        const url = new URL(baseDbUrl)
        url.pathname = '/postgres'
        return url.toString()
      })(),
    })
    await admin.connect()
    await admin.query('DROP DATABASE IF EXISTS rc322_peer_acceptance WITH (FORCE)')
    await admin.query('CREATE DATABASE rc322_peer_acceptance')
    await admin.end()

    // The config module's default export is a Promise (buildConfig is
    // async); spreading it unawaited would copy nothing but the override.
    const baseConfig = await config
    const configA = {
      ...(baseConfig as any),
      db: postgresAdapter({
        idType: 'uuid',
        migrationDir: path.resolve(process.cwd(), 'src/migrations'),
        pool: { connectionString: peerDbUrl },
        push: false,
      }),
    }
    payloadA = await getPayload({ config: configA, key: 'rc322-install-a' })
    await (payloadA.db as any).migrate({ migrations })

    payloadB = await getPayload({ config })

    siteA = await makeSite(payloadA, 'a')
    siteB1 = await makeSite(payloadB, 'b1')
    siteB2 = await makeSite(payloadB, 'b2')

    // Out-of-band pairing: each operator stores the other's origin and
    // public key, bound to one of their own sites.
    linkOnA = await payloadA.create({
      collection: 'renegade-peer-links',
      data: {
        name: 'Install B',
        peerOrigin: ORIGIN_B,
        site: siteA.id,
        peerPublicKey: pem(keyPairB.publicKey, 'public'),
        state: 'active',
        establishedAt: new Date().toISOString(),
      },
      overrideAccess: true,
    } as never)
    linkOnB = await payloadB.create({
      collection: 'renegade-peer-links',
      data: {
        name: 'Install A',
        peerOrigin: ORIGIN_A,
        site: siteB1.id,
        peerPublicKey: pem(keyPairA.publicKey, 'public'),
        state: 'active',
        establishedAt: new Date().toISOString(),
      },
      overrideAccess: true,
    } as never)

    await payloadA.updateGlobal({
      slug: 'network-settings',
      data: { canonicalOrigin: ORIGIN_A },
      overrideAccess: true,
    } as never)

    // RC4-12: B must know its own origin — v2 envelopes are
    // recipient-bound, and the receiver checks the address against it.
    const priorSettingsB = (await payloadB.findGlobal({
      slug: 'network-settings',
      overrideAccess: true,
    })) as unknown as { canonicalOrigin?: string }
    priorCanonicalOriginB = priorSettingsB.canonicalOrigin
    await payloadB.updateGlobal({
      slug: 'network-settings',
      data: { canonicalOrigin: ORIGIN_B },
      overrideAccess: true,
    } as never)

    process.env.RENEGADE_LINK_PRIVATE_KEY_PEM = pem(keyPairA.privateKey, 'private')
  })

  afterAll(async () => {
    delete process.env.RENEGADE_LINK_PRIVATE_KEY_PEM
    delete process.env.NETWORK_LOCAL_PEER_ORIGINS
    if (priorCanonicalOriginB !== undefined)
      await payloadB
        .updateGlobal({
          slug: 'network-settings',
          data: { canonicalOrigin: priorCanonicalOriginB },
          overrideAccess: true,
        } as never)
        .catch(() => undefined)
    await (payloadA?.db as any)?.destroy?.()
  })

  it('syndicates one item from A onto the site B bound to the link — and nowhere else', async () => {
    const result = await sendSyndication(payloadA, {
      linkId: String(linkOnA.id),
      kind: 'item',
      item,
      transport,
    })
    expect(result.accepted).toBe(true)
    expect(result.outcome).toBe('received')

    const docs = await itemsOnB()
    expect(docs).toHaveLength(1)
    expect(String(docs[0].site)).toBe(String(siteB1.id))
    expect(docs[0].title).toBe('Hello from A')
    expect(docs[0].state).toBe('received')

    // The read path serves the bound site only (#71: the link cannot
    // leak content onto B's other site).
    expect(await listSyndicatedItems(payloadB, String(siteB1.id))).toHaveLength(1)
    expect(await listSyndicatedItems(payloadB, String(siteB2.id))).toHaveLength(0)
  })

  it('re-syndicating the same item updates it instead of duplicating it', async () => {
    const result = await sendSyndication(payloadA, {
      linkId: String(linkOnA.id),
      kind: 'item',
      item: { ...item, title: 'Hello from A (revised)' },
      transport,
    })
    expect(result.outcome).toBe('updated')
    const docs = await itemsOnB()
    expect(docs).toHaveLength(1)
    expect(docs[0].title).toBe('Hello from A (revised)')
  })

  it('rejects a delivery signed with the wrong key, and one from an untrusted origin', async () => {
    const forgedBody = JSON.stringify({
      protocol: 'renegade-link/2',
      kind: 'item',
      sourceOrigin: ORIGIN_A,
      recipientOrigin: ORIGIN_B,
      deliveryId: randomUUID(),
      sequence: 99,
      via: [ORIGIN_A],
      item: { id: 'post-forged', kind: 'post', title: 'Forged', body: 'Not from A.' },
    })
    const forged = signSyndicationRequest(pem(keyPairB.privateKey, 'private'), forgedBody, ORIGIN_B)
    const forgedResponse = await syndicateRoute(
      new Request(`${ORIGIN_B}/api/network/renegade/syndicate`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-renegade-origin': ORIGIN_A,
          'x-renegade-date': forged.date,
          'x-renegade-signature': forged.signature,
        },
        body: forgedBody,
      }),
    )
    expect(forgedResponse.status).toBe(401)

    const strangerBody = JSON.stringify({
      protocol: 'renegade-link/2',
      kind: 'item',
      sourceOrigin: ORIGIN_C,
      recipientOrigin: ORIGIN_B,
      deliveryId: randomUUID(),
      sequence: 1,
      via: [ORIGIN_C],
      item: { id: 'post-c', kind: 'post', title: 'From C', body: 'Untrusted install.' },
    })
    const stranger = signSyndicationRequest(
      pem(keyPairC.privateKey, 'private'),
      strangerBody,
      ORIGIN_B,
    )
    const strangerResponse = await syndicateRoute(
      new Request(`${ORIGIN_B}/api/network/renegade/syndicate`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-renegade-origin': ORIGIN_C,
          'x-renegade-date': stranger.date,
          'x-renegade-signature': stranger.signature,
        },
        body: strangerBody,
      }),
    )
    expect(strangerResponse.status).toBe(401)

    const all = await payloadB.find({
      collection: 'syndicated-items',
      limit: 100,
      depth: 0,
      overrideAccess: true,
    })
    expect(all.docs.filter((doc: any) => doc.sourceItemId !== 'post-1')).toHaveLength(0)
  })

  it('a sender withdraw removes the item from the read path', async () => {
    const result = await sendSyndication(payloadA, {
      linkId: String(linkOnA.id),
      kind: 'withdraw',
      item,
      transport,
    })
    expect(result.outcome).toBe('withdrawn')
    const docs = await itemsOnB()
    expect(docs).toHaveLength(1)
    expect(docs[0].state).toBe('withdrawn')
    expect(await listSyndicatedItems(payloadB, String(siteB1.id))).toHaveLength(0)
  })

  it('revoking the link on B withdraws prior items and refuses further deliveries', async () => {
    // Bring the item back first so the revocation has something to withdraw.
    await sendSyndication(payloadA, {
      linkId: String(linkOnA.id),
      kind: 'item',
      item,
      transport,
    })
    expect(await listSyndicatedItems(payloadB, String(siteB1.id))).toHaveLength(1)

    const { withdrawnCount } = await revokePeerLink(payloadB, String(linkOnB.id))
    expect(withdrawnCount).toBe(1)
    const docs = await itemsOnB()
    expect(docs[0].state).toBe('withdrawn')
    expect(await listSyndicatedItems(payloadB, String(siteB1.id))).toHaveLength(0)

    // A's next delivery is refused by B (the send surfaces the refusal).
    await expect(
      sendSyndication(payloadA, {
        linkId: String(linkOnA.id),
        kind: 'item',
        item: { ...item, id: 'post-2' },
        transport,
      }),
    ).rejects.toThrow(/401/)
    const post2 = await payloadB.find({
      collection: 'syndicated-items',
      where: { sourceItemId: { equals: 'post-2' } },
      depth: 0,
      overrideAccess: true,
    })
    expect(post2.docs).toHaveLength(0)
  })

  it('a revoked link on the sender side refuses to send at all', async () => {
    await revokePeerLink(payloadA, String(linkOnA.id))
    const before = transportCalls
    await expect(
      sendSyndication(payloadA, {
        linkId: String(linkOnA.id),
        kind: 'item',
        item: { ...item, id: 'post-3' },
        transport,
      }),
    ).rejects.toThrow(/not active/)
    expect(transportCalls).toBe(before)
  })

  // ---- RC4-12 (#70) v2 proofs -------------------------------------------
  // The tests above end with both links revoked; these re-activate them
  // and use fresh item ids so sequence state starts clean.
  const reactivate = async () => {
    await payloadA.update({
      collection: 'renegade-peer-links',
      id: String(linkOnA.id),
      data: { state: 'active' },
      overrideAccess: true,
    } as never)
    await payloadB.update({
      collection: 'renegade-peer-links',
      id: String(linkOnB.id),
      data: { state: 'active' },
      overrideAccess: true,
    } as never)
  }
  const itemOnB = async (sourceItemId: string) =>
    (
      await payloadB.find({
        collection: 'syndicated-items',
        where: { dedupeKey: { equals: `${ORIGIN_A}|${sourceItemId}` } },
        depth: 0,
        overrideAccess: true,
      })
    ).docs[0] as any

  it('RC4-12: a captured envelope replayed after withdraw is rejected and the item stays withdrawn', async () => {
    await reactivate()
    let captured: { url: string; init: RequestInit } | null = null
    const capturing = async (url: string, init: RequestInit) => {
      captured = { url, init }
      return transport(url, init)
    }
    const replayItem = {
      id: 'post-replay',
      kind: 'post' as const,
      title: 'Replay me',
      body: 'Once.',
    }
    await sendSyndication(payloadA, {
      linkId: String(linkOnA.id),
      kind: 'item',
      item: replayItem,
      transport: capturing,
    })
    expect((await itemOnB('post-replay'))?.state).toBe('received')
    await sendSyndication(payloadA, {
      linkId: String(linkOnA.id),
      kind: 'withdraw',
      item: replayItem,
      transport,
    })
    expect((await itemOnB('post-replay'))?.state).toBe('withdrawn')

    // Exact replay of the captured pre-withdraw request: duplicate
    // deliveryId → 409, and the item does not resurrect.
    const replayResponse = await syndicateRoute(
      new Request(captured!.url, { ...captured!.init, method: 'POST' }),
    )
    expect(replayResponse.status).toBe(409)
    expect((await itemOnB('post-replay'))?.state).toBe('withdrawn')

    // Same stale sequence under a FRESH delivery id, re-signed: still
    // rejected as stale, title untouched.
    const staleBody = JSON.parse(String(captured!.init.body))
    staleBody.deliveryId = randomUUID()
    staleBody.item = { ...staleBody.item, title: 'Resurrected by replay' }
    const staleRaw = JSON.stringify(staleBody)
    const staleSig = signSyndicationRequest(pem(keyPairA.privateKey, 'private'), staleRaw, ORIGIN_B)
    const staleResponse = await syndicateRoute(
      new Request(`${ORIGIN_B}/api/network/renegade/syndicate`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-renegade-origin': ORIGIN_A,
          'x-renegade-date': staleSig.date,
          'x-renegade-signature': staleSig.signature,
        },
        body: staleRaw,
      }),
    )
    expect(staleResponse.status).toBe(409)
    const doc = await itemOnB('post-replay')
    expect(doc?.state).toBe('withdrawn')
    expect(doc?.title).toBe('Replay me')
  })

  it('RC4-12: an envelope addressed to B is rejected at a third install trusting the same key', async () => {
    const body = JSON.stringify({
      protocol: 'renegade-link/2',
      kind: 'item',
      sourceOrigin: ORIGIN_A,
      recipientOrigin: ORIGIN_B,
      deliveryId: randomUUID(),
      sequence: 50,
      via: [ORIGIN_A],
      item: { id: 'post-third', kind: 'post', title: 'For B only', body: 'Addressed to B.' },
    })
    const signed = signSyndicationRequest(pem(keyPairA.privateKey, 'private'), body, ORIGIN_B)
    const headers = new Headers({
      'x-renegade-origin': ORIGIN_A,
      'x-renegade-date': signed.date,
      'x-renegade-signature': signed.signature,
    })
    // Install C's receiver context: same trusted peer link on B's data,
    // but the expected recipient is C — the B-addressed envelope fails.
    await expect(
      receiveSyndication(payloadB, { headers, rawBody: body, expectedRecipientOrigin: ORIGIN_C }),
    ).rejects.toMatchObject({ status: 401 })
    expect(await itemOnB('post-third')).toBeUndefined()
  })

  it('RC4-12: a loop A→B→A is rejected with an audit event', async () => {
    const body = JSON.stringify({
      protocol: 'renegade-link/2',
      kind: 'item',
      sourceOrigin: ORIGIN_A,
      recipientOrigin: ORIGIN_B,
      deliveryId: randomUUID(),
      sequence: 60,
      via: [ORIGIN_A, ORIGIN_B],
      item: { id: 'post-loop', kind: 'post', title: 'Loop', body: 'Circling.' },
    })
    const signed = signSyndicationRequest(pem(keyPairA.privateKey, 'private'), body, ORIGIN_B)
    const response = await syndicateRoute(
      new Request(`${ORIGIN_B}/api/network/renegade/syndicate`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-renegade-origin': ORIGIN_A,
          'x-renegade-date': signed.date,
          'x-renegade-signature': signed.signature,
        },
        body,
      }),
    )
    expect(response.status).toBe(401)
    expect(await itemOnB('post-loop')).toBeUndefined()
    const audits = await payloadB.find({
      collection: 'network-audit-events',
      where: { action: { equals: 'renegade.delivery_rejected' } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    })
    expect(audits.docs.some((doc: any) => (doc.details as any)?.reason === 'loop')).toBe(true)
  })

  it('RC4-12: durable outbox retries — transport fails twice, succeeds third; always-fails lands failed', async () => {
    const queued = await sendSyndication(payloadA, {
      linkId: String(linkOnA.id),
      kind: 'item',
      item: { id: 'post-outbox', kind: 'post', title: 'Outbox', body: 'Eventually.' },
    })
    expect(queued.outcome).toBe('queued')
    let calls = 0
    const flaky = async (url: string, init: RequestInit) => {
      calls += 1
      if (calls < 3) return new Response('peer down', { status: 502 })
      return transport(url, init)
    }
    await expect(
      executeRenegadeDelivery(payloadA, String((queued as any).recordId), flaky as never),
    ).rejects.toThrow(/502/)
    await expect(
      executeRenegadeDelivery(payloadA, String((queued as any).recordId), flaky as never),
    ).rejects.toThrow(/502/)
    const done = await executeRenegadeDelivery(
      payloadA,
      String((queued as any).recordId),
      flaky as never,
    )
    expect(done.status).toBe('delivered')
    const record = (await payloadA.findByID({
      collection: 'renegade-deliveries' as never,
      id: String((queued as any).recordId),
      overrideAccess: true,
    })) as any
    expect(record.attempts).toBe(3)
    expect(record.receipt?.outcome).toBe('received')
    expect((await itemOnB('post-outbox'))?.state).toBe('received')

    const doomed = await sendSyndication(payloadA, {
      linkId: String(linkOnA.id),
      kind: 'item',
      item: { id: 'post-doomed', kind: 'post', title: 'Doomed', body: 'Never lands.' },
    })
    const dead = async () => new Response('peer down', { status: 500 })
    await expect(
      executeRenegadeDelivery(payloadA, String((doomed as any).recordId), dead as never),
    ).rejects.toThrow()
    await expect(
      executeRenegadeDelivery(payloadA, String((doomed as any).recordId), dead as never),
    ).rejects.toThrow()
    const failed = await executeRenegadeDelivery(
      payloadA,
      String((doomed as any).recordId),
      dead as never,
    )
    expect(failed.status).toBe('failed')
    expect(await itemOnB('post-doomed')).toBeUndefined()
  })

  it('RC4-12: real-HTTP leg — defaultTransport posts over HTTPS to a node:https server running B’s route handler', async () => {
    // Self-signed loopback certificate (openssl is present in the CI
    // image); the loopback origin is declared via
    // NETWORK_LOCAL_PEER_ORIGINS, the install's explicit local-peer
    // mechanism, and TLS verification is relaxed for this leg only.
    const dir = mkdtempSync(path.join(tmpdir(), 'rc412-http-'))
    execFileSync('openssl', [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      path.join(dir, 'key.pem'),
      '-out',
      path.join(dir, 'cert.pem'),
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ])
    const server = createServer(
      {
        key: readFileSync(path.join(dir, 'key.pem')),
        cert: readFileSync(path.join(dir, 'cert.pem')),
      },
      (req, res) => {
        const chunks: Buffer[] = []
        req.on('data', (chunk) => chunks.push(chunk as Buffer))
        req.on('end', async () => {
          const rawBody = Buffer.concat(chunks).toString('utf8')
          const response = await syndicateRoute(
            new Request(`https://127.0.0.1/api/network/renegade/syndicate`, {
              method: 'POST',
              headers: req.headers as never,
              body: rawBody,
            }),
          )
          res.writeHead(response.status, { 'content-type': 'application/json' })
          res.end(await response.text())
        })
      },
    )
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    const loopOrigin = `https://127.0.0.1:${port}`
    process.env.NETWORK_LOCAL_PEER_ORIGINS = loopOrigin
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
    // B's recipient check compares against its configured origin; for
    // this leg the loopback origin IS B's address.
    await payloadB.updateGlobal({
      slug: 'network-settings',
      data: { canonicalOrigin: loopOrigin },
      overrideAccess: true,
    } as never)
    const httpLink = await payloadA.create({
      collection: 'renegade-peer-links',
      data: {
        name: 'Install B (loopback HTTP leg)',
        peerOrigin: loopOrigin,
        site: siteA.id,
        peerPublicKey: pem(keyPairB.publicKey, 'public'),
        state: 'active',
        establishedAt: new Date().toISOString(),
      },
      overrideAccess: true,
    } as never)
    try {
      const queued = await sendSyndication(payloadA, {
        linkId: String(httpLink.id),
        kind: 'item',
        item: {
          id: 'post-http',
          kind: 'post',
          title: 'Over real HTTP',
          body: 'No hand-delivered Request.',
        },
      })
      // No transport argument: the REAL defaultTransport performs the
      // HTTPS POST to the node:https server above.
      const done = await executeRenegadeDelivery(payloadA, String((queued as any).recordId))
      expect(done.status).toBe('delivered')
      const doc = (
        await payloadB.find({
          collection: 'syndicated-items',
          where: { dedupeKey: { equals: `${ORIGIN_A}|post-http` } },
          depth: 0,
          overrideAccess: true,
        })
      ).docs[0] as any
      expect(doc?.state).toBe('received')
      expect(doc?.title).toBe('Over real HTTP')
    } finally {
      server.close()
      delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
      delete process.env.NETWORK_LOCAL_PEER_ORIGINS
      await payloadB.updateGlobal({
        slug: 'network-settings',
        data: { canonicalOrigin: ORIGIN_B },
        overrideAccess: true,
      } as never)
    }
  })
})
