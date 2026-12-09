/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { encryptSecret } from '../../src/modules/social/security'
import {
  parseHttpsmsInbound,
  parseTwilioInboundForm,
  resolveHttpsmsApiKey,
  resolveTwilioAuthToken,
  timingSafeStringEqual,
  twilioWebhookUrl,
  verifyTwilioSignature,
} from '../../src/modules/telecom/inbound-webhook'

function twilioSign(authToken: string, url: string, params: Record<string, string>): string {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, key) => acc + key + params[key], url)
  return createHmac('sha1', authToken).update(Buffer.from(data, 'utf8')).digest('base64')
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('HARD-03 inbound telecom webhook — Twilio signature verification', () => {
  const url = 'https://example.test/api/telecom/webhook/twilio'
  const params = {
    From: '+15550101010',
    To: '+15559998888',
    Body: 'STOP',
    MessageSid: 'SM123',
  }

  it('accepts a signature computed with the account auth token', () => {
    const signature = twilioSign('token-abc', url, params)
    expect(verifyTwilioSignature({ authToken: 'token-abc', url, params, signature })).toBe(true)
  })

  it('rejects a signature from a different token', () => {
    const signature = twilioSign('token-abc', url, params)
    expect(verifyTwilioSignature({ authToken: 'token-xyz', url, params, signature })).toBe(false)
  })

  it('rejects when a signed parameter is tampered with', () => {
    const signature = twilioSign('token-abc', url, params)
    expect(
      verifyTwilioSignature({
        authToken: 'token-abc',
        url,
        params: { ...params, Body: 'START' },
        signature,
      }),
    ).toBe(false)
  })

  it('rejects a malformed signature without throwing', () => {
    expect(verifyTwilioSignature({ authToken: 'token-abc', url, params, signature: 'short' })).toBe(
      false,
    )
  })
})

describe('HARD-03 inbound telecom webhook — payload parsing', () => {
  it('parses a Twilio form body', () => {
    const raw = new URLSearchParams({
      From: '+15550101010',
      To: '+15559998888',
      Body: 'STOP',
      MessageSid: 'SM123',
    }).toString()
    const parsed = parseTwilioInboundForm(raw)
    expect(parsed.message).toEqual({
      from: '+15550101010',
      to: '+15559998888',
      text: 'STOP',
      providerMessageId: 'SM123',
    })
  })

  it('returns no message when the Twilio form lacks a sender', () => {
    const parsed = parseTwilioInboundForm(new URLSearchParams({ Body: 'STOP' }).toString())
    expect(parsed.message).toBeNull()
    expect(parsed.params.Body).toBe('STOP')
  })

  it('parses an httpSMS message.phone.received event', () => {
    const parsed = parseHttpsmsInbound(
      JSON.stringify({
        type: 'message.phone.received',
        data: { id: 'hs-1', from: '+15550101010', to: '+15559998888', content: 'STOP' },
      }),
    )
    expect(parsed.ignoredEvent).toBe(false)
    expect(parsed.message).toEqual({
      from: '+15550101010',
      to: '+15559998888',
      text: 'STOP',
      providerMessageId: 'hs-1',
    })
  })

  it('ignores non-inbound httpSMS events without treating them as errors', () => {
    const parsed = parseHttpsmsInbound(
      JSON.stringify({ type: 'message.phone.sent', data: { id: 'hs-2' } }),
    )
    expect(parsed.message).toBeNull()
    expect(parsed.ignoredEvent).toBe(true)
  })

  it('rejects a non-JSON httpSMS body', () => {
    const parsed = parseHttpsmsInbound('not json')
    expect(parsed.message).toBeNull()
    expect(parsed.ignoredEvent).toBe(false)
  })
})

describe('HARD-03 inbound telecom webhook — provider secret resolution (req 1)', () => {
  it('uses the plaintext token when no envelope variable is set', () => {
    expect(resolveTwilioAuthToken({ TWILIO_AUTH_TOKEN: 'plain-token' } as any)).toBe('plain-token')
    expect(resolveHttpsmsApiKey({ HTTPSMS_API_KEY: 'plain-key' } as any)).toBe('plain-key')
  })

  it('returns null when nothing is configured', () => {
    expect(resolveTwilioAuthToken({} as any)).toBeNull()
    expect(resolveHttpsmsApiKey({} as any)).toBeNull()
  })

  it('prefers the encrypted envelope and decrypts it', () => {
    vi.stubEnv('RENEGADE_ENCRYPTION_KEY', '9'.repeat(64))
    const enc = `enc:${encryptSecret('sealed-token')}`
    expect(
      resolveTwilioAuthToken({
        TWILIO_AUTH_TOKEN_ENC: enc,
        TWILIO_AUTH_TOKEN: 'plain-token',
      } as any),
    ).toBe('sealed-token')
  })

  it('fails closed on a tampered envelope — never falls back to plaintext', () => {
    vi.stubEnv('RENEGADE_ENCRYPTION_KEY', '9'.repeat(64))
    const enc = `enc:${encryptSecret('sealed-token')}`
    const tampered = `${enc.slice(0, -2)}xx`
    expect(
      resolveTwilioAuthToken({
        TWILIO_AUTH_TOKEN_ENC: tampered,
        TWILIO_AUTH_TOKEN: 'plain-token',
      } as any),
    ).toBeNull()
  })
})

describe('HARD-03 inbound telecom webhook — helpers', () => {
  it('compares strings in a length-safe way', () => {
    expect(timingSafeStringEqual('abc', 'abc')).toBe(true)
    expect(timingSafeStringEqual('abc', 'abd')).toBe(false)
    expect(timingSafeStringEqual('abc', 'abcd')).toBe(false)
    expect(timingSafeStringEqual('', 'a')).toBe(false)
  })

  it('builds the Twilio webhook URL from APP_URL without a trailing slash', () => {
    expect(twilioWebhookUrl({ APP_URL: 'https://cms.example.test/' } as any)).toBe(
      'https://cms.example.test/api/telecom/webhook/twilio',
    )
  })
})
