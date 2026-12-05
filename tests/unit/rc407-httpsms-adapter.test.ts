import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createHttpsmsTelecomAdapter,
  httpsmsProviderCapabilities,
} from '@/modules/telecom/httpsms-provider'
import { selectTelecomAdapter, telecomProviderTruth } from '@/modules/telecom/tasks'
import type { TelecomDeliveryRequest } from '@/modules/telecom/delivery'

/**
 * RC4-07 (#31): the httpSMS adapter — an Android phone + SIM as the
 * SMS gateway behind the telecom seam. The discipline mirrors the
 * Twilio adapter and the social receipt gate: live sends require the
 * explicit TELECOM_ALLOW_OUTBOUND switch, acceptance without a usable
 * message ID is an unknown outcome (never a receipt, never a blindly
 * retryable failure), provider text is redacted before it can carry
 * the API key anywhere, and no CPaaS cost estimate is fabricated for
 * a rail that rides the operator's own phone plan.
 */

const API_KEY = 'TEST_HTTPSMS_API_KEY_67890'
const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const request: TelecomDeliveryRequest = {
  from: '+18005550199',
  to: '+14155550100',
  text: 'Your Renegade sign-in code is 424242',
  channel: 'sms',
  idempotencyKey: 'telecom:message-1:subscriber-1',
  purpose: 'transactional',
}

function configuredAdapter(overrides: Record<string, unknown> = {}) {
  return createHttpsmsTelecomAdapter({
    apiKey: API_KEY,
    fromNumber: '+18005550199',
    allowOutboundLiveSend: true,
    ...overrides,
  })
}

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as unknown as Response
}

describe('httpSMS adapter configuration gates', () => {
  it('fails closed when the API key is unconfigured', async () => {
    const adapter = createHttpsmsTelecomAdapter({})
    expect((await adapter.health()).status).toBe('disabled')
    const sendRes = await adapter.send(request)
    expect(sendRes.ok).toBe(false)
    if (!sendRes.ok) expect(sendRes.failure.code).toBe('authentication_failed')
  })

  it('refuses outbound live send unless explicitly permitted by configuration', async () => {
    const adapter = configuredAdapter({ allowOutboundLiveSend: false })
    const sendRes = await adapter.send(request)
    expect(sendRes.ok).toBe(false)
    if (!sendRes.ok) {
      expect(sendRes.failure.code).toBe('telecom_disabled')
      expect(sendRes.failure.message).toMatch(/TELECOM_ALLOW_OUTBOUND/i)
    }
  })

  it('declares SMS only — no RCS, no capability lookup it cannot do', () => {
    expect(httpsmsProviderCapabilities.channels).toEqual(['sms'])
    expect(httpsmsProviderCapabilities.rcs?.capabilityLookup).toBe(false)
    expect(httpsmsProviderCapabilities.supportsReconciliation).toBe(true)
  })

  it('refuses non-SMS channels and media honestly instead of downgrading silently', async () => {
    const adapter = configuredAdapter()
    const rcs = await adapter.send({ ...request, channel: 'rcs' })
    expect(rcs.ok).toBe(false)
    if (!rcs.ok) expect(rcs.failure.code).toBe('capability_mismatch')
    const mms = await adapter.send({ ...request, mediaUrls: ['https://cdn.example/img.png'] })
    expect(mms.ok).toBe(false)
    if (!mms.ok) expect(mms.failure.code).toBe('capability_mismatch')
  })
})

describe('httpSMS adapter send honesty', () => {
  it('sends through the real API shape: x-api-key header, from/to/content, request_id tracker', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        jsonResponse(202, { data: { id: 'msg-uuid-1', status: 'pending' }, status: 'success' }),
      )
    globalThis.fetch = fetchMock

    const result = await configuredAdapter().send(request)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.providerMessageId).toBe('msg-uuid-1')
      expect(result.provider).toBe('httpsms-telecom')
      // The operator's own phone plan carries the cost; no CPaaS
      // per-segment estimate may be fabricated for this rail.
      expect(result.estimatedCost).toBeUndefined()
    }

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api.httpsms.com/v1/messages/send')
    expect((init.headers as Record<string, string>)['x-api-key']).toBe(API_KEY)
    const body = JSON.parse(String(init.body)) as Record<string, string>
    expect(body).toMatchObject({
      content: request.text,
      from: '+18005550199',
      to: request.to,
      request_id: request.idempotencyKey,
    })
  })

  it('settles unknown — never a receipt — when acceptance returns no message ID', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(202, { data: {}, status: 'success' }))
    const result = await configuredAdapter().send(request)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failure.kind).toBe('unknown')
      expect(result.failure.code).toBe('unknown_outcome')
    }
  })

  it('settles unknown when the network fails before any HTTP response', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('connection reset by peer'))
    const result = await configuredAdapter().send(request)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failure.kind).toBe('unknown')
      expect(result.failure.code).toBe('unknown_outcome')
    }
  })

  it('settles unknown on a 5xx acceptance failure — queueing is unproven', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(jsonResponse(503, { message: 'upstream unavailable', status: 'error' }))
    const result = await configuredAdapter().send(request)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failure.kind).toBe('unknown')
      expect(result.failure.code).toBe('unknown_outcome')
    }
  })

  it('maps 401 to authentication_failed and never leaks the API key in provider text', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        jsonResponse(401, { message: `bad key ${API_KEY} rejected`, status: 'error' }),
      )
    const result = await configuredAdapter().send(request)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failure.code).toBe('authentication_failed')
      expect(result.failure.message).not.toContain(API_KEY)
    }
  })
})

describe('httpSMS adapter connection and reconciliation', () => {
  it('verifies the connection through phone heartbeats', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(jsonResponse(200, { data: [{ id: 'hb-1' }], status: 'success' }))
    const health = await configuredAdapter().verifyConnection()
    expect(health.status).toBe('healthy')
  })

  it('reports degraded — API reachable, phone silent — when no heartbeat exists', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(200, { data: [], status: 'success' }))
    const health = await configuredAdapter().verifyConnection()
    expect(health.status).toBe('degraded')
    expect(health.error?.message).toMatch(/phone/i)
  })

  it('reconciles a delivered message to an accepted result', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        jsonResponse(200, { data: { id: 'msg-uuid-1', status: 'delivered' }, status: 'success' }),
      )
    const reconciled = await configuredAdapter().reconcile?.({
      idempotencyKey: request.idempotencyKey,
      providerMessageId: 'msg-uuid-1',
    })
    expect(reconciled?.ok).toBe(true)
    if (reconciled?.ok) expect(reconciled.providerMessageId).toBe('msg-uuid-1')
  })

  it('leaves a still-pending message unsettled instead of guessing', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        jsonResponse(200, { data: { id: 'msg-uuid-1', status: 'pending' }, status: 'success' }),
      )
    const reconciled = await configuredAdapter().reconcile?.({
      idempotencyKey: request.idempotencyKey,
      providerMessageId: 'msg-uuid-1',
    })
    expect(reconciled).toBeNull()
  })

  it('surfaces a phone-side failure with the provider reason', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        data: { id: 'msg-uuid-1', status: 'failed', failure_reason: 'NO_CREDIT' },
        status: 'success',
      }),
    )
    const reconciled = await configuredAdapter().reconcile?.({
      idempotencyKey: request.idempotencyKey,
      providerMessageId: 'msg-uuid-1',
    })
    expect(reconciled?.ok).toBe(false)
    if (reconciled && !reconciled.ok) {
      expect(reconciled.failure.message).toContain('NO_CREDIT')
    }
  })
})

describe('httpSMS provider selection and operator truth', () => {
  it('selects the httpSMS adapter only in httpsms mode with a key', () => {
    vi.stubEnv('TELECOM_MODE', 'httpsms')
    vi.stubEnv('HTTPSMS_API_KEY', API_KEY)
    expect(selectTelecomAdapter().id).toBe('httpsms-telecom')

    vi.stubEnv('HTTPSMS_API_KEY', '')
    expect(selectTelecomAdapter().id).toBe('disabled-telecom')
  })

  it('tells the operator the truth, Firebase caveat included', () => {
    vi.stubEnv('TELECOM_MODE', 'httpsms')
    vi.stubEnv('HTTPSMS_API_KEY', API_KEY)
    vi.stubEnv('TELECOM_ALLOW_OUTBOUND', 'true')
    const truth = telecomProviderTruth()
    expect(truth.mode).toBe('live')
    expect(truth.provider).toBe('httpsms-telecom')
    expect(truth.outboundAllowed).toBe(true)
    expect(truth.routesActive).toEqual(['SMS'])
    expect(truth.name).toMatch(/Firebase Cloud Messaging/)
    expect(truth.name).toMatch(/not fully sovereign/)

    vi.stubEnv('TELECOM_ALLOW_OUTBOUND', '')
    const gated = telecomProviderTruth()
    expect(gated.outboundAllowed).toBe(false)
    expect(gated.name).toMatch(/live sends not allowed/)
  })
})
