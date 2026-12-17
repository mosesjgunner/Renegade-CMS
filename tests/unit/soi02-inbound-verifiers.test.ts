/**
 * SOI-02 — webhook verification, unit proofs (charter A04).
 *
 * Exact provider algorithms over the raw bytes, timing-safe
 * comparisons, and the subscription handshake: a valid signature
 * verifies; a forged signature, a tampered body, a wrong secret and
 * a missing header all fail; the Meta challenge echoes only on a
 * token match. Event-unit splitting and the stable dedupe key are
 * pinned here too — the same event must hash identically regardless
 * of JSON key order, or replay dedupe silently breaks.
 */
import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import {
  genericHmacVerifier,
  metaWebhookVerifier,
  providerEventKey,
  telegramWebhookVerifier,
} from '../../src/modules/social/inbound-verifiers'
import { sanitizeInboundBody } from '../../src/modules/social/inbound'

const SECRET = 'test-app-secret'
const sign = (secret: string, body: string) =>
  `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`

describe('SOI-02 Meta webhook verification', () => {
  const body = Buffer.from(
    JSON.stringify({ object: 'page', entry: [{ id: 'page-1', time: 1700000000, changes: [] }] }),
  )

  it('accepts a valid HMAC-SHA256 signature over the raw body', () => {
    const result = metaWebhookVerifier.verify({
      rawBody: body,
      headers: { 'x-hub-signature-256': sign(SECRET, body.toString()) },
      secret: SECRET,
    })
    expect(result).toEqual({ ok: true, method: 'meta-hmac-sha256' })
  })

  it('rejects a forged signature, a tampered body and a missing header', () => {
    expect(
      metaWebhookVerifier.verify({
        rawBody: body,
        headers: { 'x-hub-signature-256': sign('other-secret', body.toString()) },
        secret: SECRET,
      }).ok,
    ).toBe(false)
    expect(
      metaWebhookVerifier.verify({
        rawBody: Buffer.from(body.toString().replace('page-1', 'page-2')),
        headers: { 'x-hub-signature-256': sign(SECRET, body.toString()) },
        secret: SECRET,
      }).ok,
    ).toBe(false)
    expect(metaWebhookVerifier.verify({ rawBody: body, headers: {}, secret: SECRET }).ok).toBe(
      false,
    )
  })

  it('answers the subscription challenge only on a verify-token match', () => {
    const ok = metaWebhookVerifier.challenge?.({
      query: new URLSearchParams({
        'hub.mode': 'subscribe',
        'hub.verify_token': 'token-1',
        'hub.challenge': '12345',
      }),
      secret: SECRET,
      verifyToken: 'token-1',
    })
    expect(ok).toEqual({ status: 200, body: '12345', contentType: 'text/plain' })
    const bad = metaWebhookVerifier.challenge?.({
      query: new URLSearchParams({
        'hub.mode': 'subscribe',
        'hub.verify_token': 'wrong',
        'hub.challenge': '12345',
      }),
      secret: SECRET,
      verifyToken: 'token-1',
    })
    expect(bad?.status).toBe(403)
  })

  it('splits a payload into per-entry units carrying the remote account id', () => {
    const units = metaWebhookVerifier.eventUnits(JSON.parse(body.toString()))
    expect(units).toHaveLength(1)
    expect(units[0]?.remoteAccountId).toBe('page-1')
    expect(units[0]?.eventType).toBe('meta.page')
  })
})

describe('SOI-02 Telegram + generic verification', () => {
  it('accepts only the exact secret token', () => {
    expect(
      telegramWebhookVerifier.verify({
        rawBody: Buffer.from('{}'),
        headers: { 'x-telegram-bot-api-secret-token': 'bot-secret' },
        secret: 'bot-secret',
      }),
    ).toEqual({ ok: true, method: 'telegram-secret-token' })
    expect(
      telegramWebhookVerifier.verify({
        rawBody: Buffer.from('{}'),
        headers: { 'x-telegram-bot-api-secret-token': 'nope' },
        secret: 'bot-secret',
      }).ok,
    ).toBe(false)
  })

  it('generic HMAC verifies and the dedupe key is key-order stable', () => {
    const body = Buffer.from('{"a":1}')
    expect(
      genericHmacVerifier.verify({
        rawBody: body,
        headers: { 'x-renegade-signature': sign('s', '{"a":1}') },
        secret: 's',
      }).ok,
    ).toBe(true)
    const left = providerEventKey('facebook', {
      keySeed: { b: 2, a: { d: 4, c: 3 } },
      eventType: 'meta.page',
      remoteAccountId: 'page-1',
      payload: null,
    })
    const right = providerEventKey('facebook', {
      keySeed: { a: { c: 3, d: 4 }, b: 2 },
      eventType: 'meta.page',
      remoteAccountId: 'page-1',
      payload: null,
    })
    expect(left).toBe(right)
    expect(left.startsWith('facebook:')).toBe(true)
  })
})

describe('SOI-02 inbound body sanitization', () => {
  it('strips markup and script, bounds length, keeps plain text', () => {
    expect(sanitizeInboundBody('<p>Hello <b>world</b></p><script>alert(1)</script>')).toBe(
      'Hello world',
    )
    expect(sanitizeInboundBody('x'.repeat(20_000))).toHaveLength(10_000)
    expect(sanitizeInboundBody(null)).toBe('')
  })
})
