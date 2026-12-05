import { afterEach, describe, expect, it, vi } from 'vitest'
import { messagingHalted } from '@/modules/core/messaging-halt'
import { selectTelecomAdapter, telecomProviderTruth } from '@/modules/telecom/tasks'
import { selectEmailAdapterForBoundary } from '@/modules/email/delivery'

/**
 * RC4-07 — comms security gate item: admin kill switch. One operator
 * switch (MESSAGING_HALT=true) halts every automated outbound channel
 * at its adapter-selection choke point, independent of each channel's
 * own mode configuration. Per-channel switches and per-object stops
 * (automation pause, plan pause, approval gates) are separate layers
 * and are not weakened by this one.
 */

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('messagingHalted', () => {
  it('is true only for the exact switch value', () => {
    expect(messagingHalted({ MESSAGING_HALT: 'true' })).toBe(true)
    expect(messagingHalted({ MESSAGING_HALT: 'false' })).toBe(false)
    expect(messagingHalted({})).toBe(false)
  })
})

describe('kill switch at the channel choke points', () => {
  it('forces the telecom selector to the disabled adapter in any mode', () => {
    vi.stubEnv('TELECOM_MODE', 'twilio')
    vi.stubEnv('TWILIO_ACCOUNT_SID', 'ACxxxxxxxx')
    vi.stubEnv('TWILIO_AUTH_TOKEN', 'token')
    expect(selectTelecomAdapter().id).toBe('twilio-telecom')

    vi.stubEnv('MESSAGING_HALT', 'true')
    expect(selectTelecomAdapter().id).toBe('disabled-telecom')
    const truth = telecomProviderTruth()
    expect(truth.mode).toBe('disabled')
    expect(truth.outboundAllowed).toBe(false)
    expect(truth.name).toMatch(/kill switch/)
  })

  it('forces the email boundary selector to the disabled adapter', () => {
    const config = {
      email: { mode: 'development', boundaries: {} },
    } as never
    expect(selectEmailAdapterForBoundary('audience', config).id).not.toBe('disabled')

    vi.stubEnv('MESSAGING_HALT', 'true')
    expect(selectEmailAdapterForBoundary('audience', config).id).toBe('disabled')
    expect(selectEmailAdapterForBoundary('account', config).id).toBe('disabled')
  })
})
