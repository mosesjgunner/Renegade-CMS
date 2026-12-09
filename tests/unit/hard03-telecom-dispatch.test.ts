import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  selectTelecomAdapter,
  telecomDeliveryTask,
  telecomMarketingRecipientDailyCap,
} from '../../src/modules/telecom/tasks'
import { disabledTelecomAdapter } from '../../src/modules/telecom/delivery'
import {
  getTelecomEmulatorReceipts,
  resetTelecomEmulator,
} from '../../src/modules/telecom/emulator'
import { encryptSecret } from '../../src/modules/social/security'

/**
 * V1-HARD-03 telecom slice: sender-readiness gate (REQ-2), marketing
 * frequency cap (REQ-8), declared provider rate limit (REQ-3) and
 * encrypted provider credentials (REQ-1), driven through the real
 * telecomDeliveryTask handler with in-memory Payload doubles — the same
 * harness shape as rc1-09c-telecom.test.ts.
 *
 * The rate-limit deferral branch is proven HERE at unit level: the fake
 * payload carries a db.pool double whose query() stands in for the
 * ai_rate_windows upsert, so the real consumeRateLimit code runs (its
 * atomicity against a real database is proven in
 * tests/integration/hard03-telecom-limits.integration.test.ts).
 */

const handler = telecomDeliveryTask.handler as unknown as (args: unknown) => Promise<unknown>

const originalFetch = globalThis.fetch

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-21T14:23:10Z'))
  resetTelecomEmulator()
})

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

function fixture({
  purpose = 'marketing',
  freqCount = 0,
  rateAllowed = true,
  withPool = false,
}: {
  purpose?: string
  freqCount?: number
  rateAllowed?: boolean
  withPool?: boolean
} = {}) {
  const row: Record<string, unknown> = {
    id: 'telecom-hard03',
    status: 'queued',
    attempts: 0,
    site: 'site-one',
    message: { purpose },
    subscriber: { id: 'sub-one', member: 'member-one' },
    recipientPhone: '+14155550199',
    recipientPhoneHash: 'controlled-hash',
    idempotencyKey: 'hard03-telecom',
    messageSnapshot: { purpose, body: 'Controlled body' },
  }
  const payload: Record<string, unknown> = {
    findByID: vi.fn(async () => structuredClone(row)),
    find: vi.fn(async ({ collection }: { collection: string }) => {
      if (collection === 'consent-events')
        return { docs: [{ purpose: 'all', event: 'preference-granted' }], totalDocs: 1 }
      if (collection === 'profiles') return { docs: [{ timeZone: 'UTC' }], totalDocs: 1 }
      if (collection === 'telecom-deliveries') return { docs: [], totalDocs: freqCount }
      return { docs: [], totalDocs: 0 }
    }),
    update: vi.fn(async ({ data }: { data: object }) => Object.assign(row, data)),
    jobs: { queue: vi.fn(async () => ({})) },
  }
  if (withPool) {
    payload.db = {
      pool: {
        connect: async () => ({ query: async () => ({}), release: () => {} }),
        query: async () => (rateAllowed ? { rows: [{ count: 1 }] } : { rows: [] }),
      },
    }
  }
  return { row, payload }
}

describe('HARD-03 REQ-2 sender readiness gate', () => {
  it('fails terminally with sender_not_ready when readiness is unconfigured and never calls send', async () => {
    vi.stubEnv('TELECOM_MODE', '')
    const sendSpy = vi.spyOn(disabledTelecomAdapter, 'send')
    const { row, payload } = fixture()
    await handler({ input: { deliveryId: row.id }, req: { payload } })
    expect(row).toMatchObject({
      status: 'failed',
      attempts: 0,
      outcome: {
        code: 'sender_not_ready',
        readinessStatus: 'unconfigured',
        reason: 'Telecom transport is disabled.',
      },
    })
    expect(sendSpy).not.toHaveBeenCalled()
    expect((payload.jobs as { queue: ReturnType<typeof vi.fn> }).queue).not.toHaveBeenCalled()
  })

  it('proceeds on degraded readiness and records it on the accepted outcome', async () => {
    vi.stubEnv('TELECOM_MODE', 'twilio')
    vi.stubEnv('TWILIO_ACCOUNT_SID', 'AC-test-sid')
    vi.stubEnv('TWILIO_AUTH_TOKEN', 'test-token')
    vi.stubEnv('TELECOM_ALLOW_OUTBOUND', 'true')
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 201,
      json: async () => ({ sid: `SM${'a'.repeat(32)}` }),
      text: async () => '{}',
    })) as unknown as typeof fetch
    const { row, payload } = fixture({ withPool: true })
    await handler({ input: { deliveryId: row.id }, req: { payload } })
    expect(row).toMatchObject({
      status: 'accepted',
      provider: 'twilio-telecom',
      outcome: { senderReadiness: 'degraded', registrationStatus: 'pending' },
    })
  })
})

describe('HARD-03 REQ-8 marketing frequency cap', () => {
  it('pins the cap helper: positive integer env wins, anything else defaults to 6', () => {
    expect(telecomMarketingRecipientDailyCap({})).toBe(6)
    expect(telecomMarketingRecipientDailyCap({ TELECOM_MARKETING_RECIPIENT_DAILY_CAP: '3' })).toBe(
      3,
    )
    expect(telecomMarketingRecipientDailyCap({ TELECOM_MARKETING_RECIPIENT_DAILY_CAP: '0' })).toBe(
      6,
    )
    expect(telecomMarketingRecipientDailyCap({ TELECOM_MARKETING_RECIPIENT_DAILY_CAP: '-2' })).toBe(
      6,
    )
    expect(
      telecomMarketingRecipientDailyCap({ TELECOM_MARKETING_RECIPIENT_DAILY_CAP: 'abc' }),
    ).toBe(6)
  })

  it('fails a marketing delivery at the cap without sending', async () => {
    vi.stubEnv('TELECOM_MODE', 'emulator')
    vi.stubEnv('TELECOM_MARKETING_RECIPIENT_DAILY_CAP', '2')
    const { row, payload } = fixture({ purpose: 'marketing', freqCount: 2 })
    await handler({ input: { deliveryId: row.id }, req: { payload } })
    expect(row).toMatchObject({
      status: 'failed',
      attempts: 0,
      outcome: { code: 'frequency_cap_exceeded', sentInWindow: 2, cap: 2, windowHours: 24 },
    })
    expect(getTelecomEmulatorReceipts()).toHaveLength(0)
  })

  it('exempts transactional purpose from the cap at the same count', async () => {
    vi.stubEnv('TELECOM_MODE', 'emulator')
    vi.stubEnv('TELECOM_MARKETING_RECIPIENT_DAILY_CAP', '2')
    const { row, payload } = fixture({ purpose: 'transactional', freqCount: 2 })
    await handler({ input: { deliveryId: row.id }, req: { payload } })
    expect(row).toMatchObject({
      status: 'accepted',
      provider: 'telecom-emulator',
      outcome: { senderReadiness: 'ready', registrationStatus: 'verified' },
    })
    expect(getTelecomEmulatorReceipts()).toHaveLength(1)
  })
})

describe('HARD-03 REQ-3 provider rate limit', () => {
  it('defers like quiet hours when the atomic limiter refuses: queued, next minute + 2s, job re-queued', async () => {
    vi.stubEnv('TELECOM_MODE', 'emulator')
    const { row, payload } = fixture({ withPool: true, rateAllowed: false })
    await handler({ input: { deliveryId: row.id }, req: { payload } })
    expect(row).toMatchObject({
      status: 'queued',
      attempts: 0,
      scheduledFor: '2026-10-21T14:24:02.000Z',
      outcome: {
        code: 'provider_rate_limited',
        provider: 'telecom-emulator',
        limitPerMinute: 6000,
      },
    })
    expect((payload.jobs as { queue: ReturnType<typeof vi.fn> }).queue).toHaveBeenCalledWith({
      task: 'audience-telecom-delivery',
      input: { deliveryId: 'telecom-hard03' },
      queue: 'operations',
      waitUntil: new Date('2026-10-21T14:24:02Z'),
    })
    expect(getTelecomEmulatorReceipts()).toHaveLength(0)
  })
})

describe('HARD-03 REQ-1 encrypted provider credentials', () => {
  const KEY = '9'.repeat(64)

  it('selects Twilio from TWILIO_AUTH_TOKEN_ENC and keeps the plaintext path unchanged', () => {
    vi.stubEnv('RENEGADE_ENCRYPTION_KEY', KEY)
    vi.stubEnv('MESSAGING_HALT', '')
    vi.stubEnv('TELECOM_MODE', 'twilio')
    vi.stubEnv('TWILIO_ACCOUNT_SID', 'AC-test-sid')
    vi.stubEnv('TWILIO_AUTH_TOKEN_ENC', `enc:${encryptSecret('tok-secret')}`)
    expect(selectTelecomAdapter().id).toBe('twilio-telecom')

    vi.stubEnv('TWILIO_AUTH_TOKEN_ENC', '')
    vi.stubEnv('TWILIO_AUTH_TOKEN', 'plain-token')
    expect(selectTelecomAdapter().id).toBe('twilio-telecom')
  })

  it('fails closed to disabled on a tampered _ENC even when the plaintext var is also set', () => {
    vi.stubEnv('RENEGADE_ENCRYPTION_KEY', KEY)
    vi.stubEnv('MESSAGING_HALT', '')
    vi.stubEnv('TELECOM_MODE', 'twilio')
    vi.stubEnv('TWILIO_ACCOUNT_SID', 'AC-test-sid')
    vi.stubEnv('TWILIO_AUTH_TOKEN', 'plain-token')
    vi.stubEnv('TWILIO_AUTH_TOKEN_ENC', 'enc:AAAA:BBBB:CCCC')
    expect(selectTelecomAdapter().id).toBe('disabled-telecom')
  })

  it('selects httpSMS from HTTPSMS_API_KEY_ENC and fails closed on tamper', () => {
    vi.stubEnv('RENEGADE_ENCRYPTION_KEY', KEY)
    vi.stubEnv('MESSAGING_HALT', '')
    vi.stubEnv('TELECOM_MODE', 'httpsms')
    vi.stubEnv('HTTPSMS_API_KEY_ENC', `enc:${encryptSecret('phone-key')}`)
    expect(selectTelecomAdapter().id).toBe('httpsms-telecom')

    vi.stubEnv('HTTPSMS_API_KEY', 'plain-key')
    vi.stubEnv('HTTPSMS_API_KEY_ENC', 'enc:AAAA:BBBB:CCCC')
    expect(selectTelecomAdapter().id).toBe('disabled-telecom')
  })
})
