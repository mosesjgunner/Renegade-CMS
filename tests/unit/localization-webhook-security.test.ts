import { createHmac } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import type { WebhookSubscription } from '../../src/modules/editorial/localization/contracts'
import {
  publicSubscription,
  rotateSubscriptionSecret,
  verifyWebhookSignature,
} from '../../src/modules/editorial/localization/webhooks'

const sign = (secret: string, timestamp: number, payload: string) =>
  `t=${timestamp},v1=${createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex')}`

describe('verifyWebhookSignature (HARD-02 HF-10)', () => {
  const payload = JSON.stringify({ event: 'approval', id: 'tr-1' })
  const now = 1_700_000_000

  it('accepts a valid primary signature', () => {
    const result = verifyWebhookSignature({
      rawPayload: payload,
      signatureHeader: sign('primary-secret', now, payload),
      primarySecret: 'primary-secret',
      now,
    })
    expect(result).toEqual({ valid: true, usedKey: 'primary' })
  })

  it('accepts a valid secondary signature during rotation', () => {
    const result = verifyWebhookSignature({
      rawPayload: payload,
      signatureHeader: sign('old-secret', now, payload),
      primarySecret: 'new-secret',
      secondarySecret: 'old-secret',
      now,
    })
    expect(result).toEqual({ valid: true, usedKey: 'secondary' })
  })

  it('rejects a signature made with the wrong secret', () => {
    const result = verifyWebhookSignature({
      rawPayload: payload,
      signatureHeader: sign('attacker-secret', now, payload),
      primarySecret: 'primary-secret',
      now,
    })
    expect(result.valid).toBe(false)
  })

  it('rejects a tampered payload and a tampered signature', () => {
    const header = sign('primary-secret', now, payload)
    expect(
      verifyWebhookSignature({
        rawPayload: `${payload} `,
        signatureHeader: header,
        primarySecret: 'primary-secret',
        now,
      }).valid,
    ).toBe(false)

    const tampered = header.replace(/v1=([a-f0-9])/, (_match, first: string) =>
      first === 'a' ? 'v1=b' : 'v1=a',
    )
    expect(
      verifyWebhookSignature({
        rawPayload: payload,
        signatureHeader: tampered,
        primarySecret: 'primary-secret',
        now,
      }).valid,
    ).toBe(false)
  })
})

describe('publicSubscription (HARD-02 HF-10)', () => {
  const subscription: WebhookSubscription = {
    id: 'sub-1',
    name: 'Translations',
    targetUrl: 'https://example.com/hook',
    primarySecret: 'primary-secret-value',
    secondarySecret: 'secondary-secret-value',
    eventTypes: ['approval'],
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }

  it('strips plaintext secrets from the rotated subscription shape', () => {
    const rotated = rotateSubscriptionSecret(subscription, 'brand-new-secret')
    const presented = publicSubscription(rotated)
    const serialized = JSON.stringify(presented)
    expect(serialized).not.toContain('brand-new-secret')
    expect(serialized).not.toContain('primary-secret-value')
    expect(serialized).not.toContain('secondary-secret-value')
    expect(presented).not.toHaveProperty('primarySecret')
    expect(presented).not.toHaveProperty('secondarySecret')
    expect(presented).toMatchObject({
      id: 'sub-1',
      name: 'Translations',
      hasPrimarySecret: true,
      hasSecondarySecret: true,
    })
  })

  it('reports an unarmed secondary accurately', () => {
    const presented = publicSubscription({ ...subscription, secondarySecret: null })
    expect(presented.hasSecondarySecret).toBe(false)
    expect(presented.hasPrimarySecret).toBe(true)
  })
})
