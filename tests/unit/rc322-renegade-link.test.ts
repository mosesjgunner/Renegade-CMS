import { generateKeyPairSync } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import {
  normalizePeerOrigin,
  parseSyndicationEnvelope,
  peerKeysFor,
  signSyndicationRequest,
  SyndicationRejection,
  validateSyndicationItem,
  verifySyndicationRequest,
} from '../../src/modules/network/renegade-link'

const pair = generateKeyPairSync('rsa', { modulusLength: 2048 })
const privatePem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
const otherPair = generateKeyPairSync('rsa', { modulusLength: 2048 })
const otherPublicPem = otherPair.publicKey.export({ type: 'spki', format: 'pem' }).toString()

const ORIGIN = 'https://install-a.rc322.test'
const RECIPIENT = 'https://install-b.rc322.test'
const body = JSON.stringify({
  protocol: 'renegade-link/2',
  kind: 'item',
  sourceOrigin: ORIGIN,
  recipientOrigin: RECIPIENT,
  deliveryId: 'delivery-1',
  sequence: 1,
  via: [ORIGIN],
  item: { id: 'post-1', kind: 'post', title: 'Hello', body: 'First syndicated post.' },
})

describe('rc322 renegade link: origin normalization', () => {
  it('accepts a bare https origin and normalizes case/trailing slash', () => {
    expect(normalizePeerOrigin('https://Install-A.rc322.test/')).toBe(ORIGIN)
  })
  it('rejects http, credentials, paths, and query strings', () => {
    for (const bad of [
      'http://install-a.rc322.test',
      'https://user:pass@install-a.rc322.test',
      'https://install-a.rc322.test/path',
      'https://install-a.rc322.test/?x=1',
      'not a url',
      '',
    ])
      expect(() => normalizePeerOrigin(bad)).toThrow(SyndicationRejection)
  })
})

describe('rc322 renegade link: envelope validation', () => {
  it('parses a well-formed envelope', () => {
    const envelope = parseSyndicationEnvelope(body)
    expect(envelope.sourceOrigin).toBe(ORIGIN)
    expect(envelope.recipientOrigin).toBe(RECIPIENT)
    expect(envelope.deliveryId).toBe('delivery-1')
    expect(envelope.sequence).toBe(1)
    expect(envelope.via).toEqual([ORIGIN])
    expect(envelope.item.id).toBe('post-1')
  })
  it('rejects v1 envelopes: no deliveryId/sequence/recipient binding means no replay defense', () => {
    const v1 = JSON.stringify({
      protocol: 'renegade-link/1',
      kind: 'item',
      sourceOrigin: ORIGIN,
      item: { id: 'post-1', kind: 'post', title: 'Hello', body: 'First syndicated post.' },
    })
    expect(() => parseSyndicationEnvelope(v1)).toThrow(SyndicationRejection)
  })
  it('rejects a via chain that does not start at the source origin', () => {
    expect(() =>
      parseSyndicationEnvelope(
        body.replace(`"via":["${ORIGIN}"]`, `"via":["https://install-z.rc322.test"]`),
      ),
    ).toThrow(SyndicationRejection)
  })
  it('rejects wrong protocol, kind, and malformed JSON', () => {
    expect(() =>
      parseSyndicationEnvelope(body.replace('renegade-link/2', 'renegade-link/3')),
    ).toThrow(SyndicationRejection)
    expect(() => parseSyndicationEnvelope(body.replace('"item"', '"teleport"'))).toThrow(
      SyndicationRejection,
    )
    expect(() => parseSyndicationEnvelope('{nope')).toThrow(SyndicationRejection)
  })
  it('rejects a sourceUrl on a foreign origin but allows one on the source origin', () => {
    expect(() =>
      validateSyndicationItem(
        { id: 'x', kind: 'post', title: 't', body: 'b', sourceUrl: 'https://evil.example/x' },
        ORIGIN,
      ),
    ).toThrow(SyndicationRejection)
    expect(
      validateSyndicationItem(
        { id: 'x', kind: 'post', title: 't', body: 'b', sourceUrl: `${ORIGIN}/posts/x` },
        ORIGIN,
      ).sourceUrl,
    ).toBe(`${ORIGIN}/posts/x`)
  })
  it('rejects oversized and empty fields', () => {
    expect(() =>
      validateSyndicationItem({ id: 'x', kind: 'post', title: '', body: 'b' }, ORIGIN),
    ).toThrow(SyndicationRejection)
    expect(() =>
      validateSyndicationItem(
        { id: 'x', kind: 'post', title: 't', body: 'b'.repeat(50_001) },
        ORIGIN,
      ),
    ).toThrow(SyndicationRejection)
    expect(() =>
      validateSyndicationItem({ id: 'x', kind: 'page', title: 't', body: 'b' }, ORIGIN),
    ).toThrow(SyndicationRejection)
  })
})

describe('rc322 renegade link: request signing', () => {
  it('verifies a signature from the matching key', () => {
    const { date, signature } = signSyndicationRequest(privatePem, body, RECIPIENT)
    expect(
      verifySyndicationRequest(publicPem, {
        rawBody: body,
        date,
        signature,
        recipientOrigin: RECIPIENT,
      }),
    ).toBe(true)
  })
  it('binds the recipient: a signature made for install B does not verify for install C', () => {
    const { date, signature } = signSyndicationRequest(privatePem, body, RECIPIENT)
    expect(
      verifySyndicationRequest(publicPem, {
        rawBody: body,
        date,
        signature,
        recipientOrigin: 'https://install-c.rc322.test',
      }),
    ).toBe(false)
  })
  it('rejects a tampered body, a wrong key, and a stale date', () => {
    const { date, signature } = signSyndicationRequest(privatePem, body, RECIPIENT)
    expect(
      verifySyndicationRequest(publicPem, {
        rawBody: body.replace('Hello', 'Forged'),
        date,
        signature,
        recipientOrigin: RECIPIENT,
      }),
    ).toBe(false)
    expect(
      verifySyndicationRequest(otherPublicPem, {
        rawBody: body,
        date,
        signature,
        recipientOrigin: RECIPIENT,
      }),
    ).toBe(false)
    const stale = signSyndicationRequest(
      privatePem,
      body,
      RECIPIENT,
      new Date(Date.now() - 10 * 60_000),
    )
    expect(
      verifySyndicationRequest(publicPem, {
        rawBody: body,
        date: stale.date,
        signature: stale.signature,
        recipientOrigin: RECIPIENT,
      }),
    ).toBe(false)
  })
})

describe('rc412 renegade link: peer key rotation set', () => {
  it('treats the legacy single key as keyId legacy and merges named keys', () => {
    const keys = peerKeysFor({
      peerPublicKey: publicPem,
      peerPublicKeys: [
        { keyId: 'k2', publicKeyPem: otherPublicPem, status: 'retiring' },
        { keyId: 'k0', publicKeyPem: otherPublicPem, status: 'retired' },
      ],
    })
    expect(keys.map((entry) => [entry.keyId, entry.status])).toEqual([
      ['legacy', 'active'],
      ['k2', 'retiring'],
      ['k0', 'retired'],
    ])
  })
  it('a named entry can retire the legacy key by reusing its keyId', () => {
    const keys = peerKeysFor({
      peerPublicKey: publicPem,
      peerPublicKeys: [{ keyId: 'legacy', publicKeyPem: publicPem, status: 'retired' }],
    })
    expect(keys).toHaveLength(1)
    expect(keys[0].status).toBe('retired')
  })
})
