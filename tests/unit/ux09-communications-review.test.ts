import { describe, expect, it } from 'vitest'
import {
  audienceTransportKey,
  campaignReviewKey,
  reviewAudienceTransport,
} from '@/modules/audience/campaign-review'
import {
  formatUtcSchedule,
  parseUtcSchedule,
  socialDispatchReceipt,
} from '@/modules/admin/communications-review'
import type { AppConfig } from '@/modules/core/config'

describe('UX-09 communications review', () => {
  it('uses the labeled UTC time and rejects invalid local field values', () => {
    expect(parseUtcSchedule('2027-01-02T18:05')).toBe('2027-01-02T18:05:00.000Z')
    expect(formatUtcSchedule('2027-01-02T18:05:00.000Z')).toMatch(/6:05\s*PM UTC/)
    expect(parseUtcSchedule('2027-02-29T13:30')).toBeNull()
    expect(parseUtcSchedule('2027-01-02T24:00')).toBeNull()
    expect(parseUtcSchedule('2027-01-02T18:05-06:00')).toBeNull()
  })
  it('never reports a future social item as dispatched or an unknown outcome as published', () => {
    expect(socialDispatchReceipt({ skipped: true, reason: 'not-due', status: 'scheduled' })).toBe(
      'Not dispatched. This post is not due yet and remains scheduled.',
    )
    expect(socialDispatchReceipt({ status: 'unknown' })).toMatch(/Reconcile before retrying/)
    expect(socialDispatchReceipt()).toMatch(/No dispatch result/)
  })
  it('uses the actual audience transport, not the account boundary or just the global flag', () => {
    const config = (email: unknown) => ({ email }) as AppConfig
    const sink = reviewAudienceTransport(
      config({ mode: 'development', from: 'local@example.test' }),
    )
    const disabled = reviewAudienceTransport(config({ mode: 'disabled' }))
    const live = reviewAudienceTransport(
      config({
        mode: 'disabled',
        boundaries: {
          audience: {
            provider: 'postmark',
            from: 'news@example.test',
            postmark: { serverToken: 'fixture-only' },
          },
          account: { from: 'accounts@example.test' },
        },
      }),
    )
    expect(sink).toEqual({
      mode: 'sink',
      provider: 'development-capture',
      from: 'local@example.test',
    })
    expect(disabled.mode).toBe('disabled')
    expect(live).toEqual({ mode: 'live', provider: 'postmark-audience', from: 'news@example.test' })
    expect(audienceTransportKey(live)).not.toBe(audienceTransportKey(sink))
  })
  it('binds review to site, sender, time, pause state and the audience', () => {
    const input = {
      siteId: 'A',
      userId: 'operator',
      paused: false,
      transportKey: 'sink',
      message: { subject: 'Safety check', scheduledFor: '2030-01-01T01:00:00Z' },
      audience: {
        version: '1',
        counts: { eligible: 2 },
        recipients: [
          { subscriberId: 'a', email: 'first@example.test' },
          { subscriberId: 'b', email: 'second@example.test' },
        ],
      },
    }
    const key = (review: typeof input) => campaignReviewKey('local-test-only-fixture-key', review)
    const original = key(input)
    expect(original).toMatch(/^[a-f0-9]{64}$/)
    expect(key({ ...input, siteId: 'B' })).not.toBe(original)
    expect(key({ ...input, paused: true })).not.toBe(original)
    expect(key({ ...input, transportKey: 'live' })).not.toBe(original)
    expect(key({ ...input, message: { ...input.message, subject: 'Changes' } })).not.toBe(original)
    expect(
      key({
        ...input,
        audience: { ...input.audience, recipients: [...input.audience.recipients].reverse() },
      }),
    ).toBe(original)
    expect(
      key({
        ...input,
        audience: {
          ...input.audience,
          recipients: [
            { subscriberId: 'a', email: 'changed@example.test' },
            input.audience.recipients[1],
          ],
        },
      }),
    ).not.toBe(original)
  })
})
