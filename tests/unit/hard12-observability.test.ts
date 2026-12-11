import { describe, expect, it } from 'vitest'
import { buildOperationalEvent, newCorrelationId } from '@/modules/core/observability'

/**
 * HARD-12 / HC-110: the structured event envelope contract — every
 * operational/security event carries timestamp, correlation, site,
 * actor class/id, operation, outcome and a safe error code, and no
 * secret-bearing detail survives the builder.
 */
describe('HC-110 operational event envelope', () => {
  it('builds a complete envelope with defaults', () => {
    const event = buildOperationalEvent({
      actorClass: 'worker',
      operation: 'operations.queue_depth.sampled',
      outcome: 'succeeded',
      now: new Date('2026-12-10T12:00:00.000Z'),
    })
    expect(event.timestamp).toBe('2026-12-10T12:00:00.000Z')
    expect(event.correlationId).toMatch(/^op-/)
    expect(event.siteId).toBeNull()
    expect(event.actor).toEqual({ class: 'worker', id: null })
    expect(event.errorCode).toBeNull()
    expect(event.detail).toBeNull()
  })

  it('keeps correlation, site and actor when supplied', () => {
    const event = buildOperationalEvent({
      correlationId: 'op-fixed-1',
      siteId: 'site-9',
      actorClass: 'staff',
      actorId: 'user-3',
      operation: 'identity.recovery_codes.rotated',
      outcome: 'succeeded',
    })
    expect(event.correlationId).toBe('op-fixed-1')
    expect(event.siteId).toBe('site-9')
    expect(event.actor).toEqual({ class: 'staff', id: 'user-3' })
  })

  it('rejects malformed operations and error codes', () => {
    expect(() =>
      buildOperationalEvent({
        actorClass: 'system',
        operation: 'Not An Operation!',
        outcome: 'failed',
      }),
    ).toThrow(/operation/i)
    expect(() =>
      buildOperationalEvent({
        actorClass: 'system',
        operation: 'operations.demo',
        outcome: 'failed',
        errorCode: 'Something Broke Badly',
      }),
    ).toThrow(/error code/i)
  })

  it('refuses an error code on a non-failed outcome', () => {
    expect(() =>
      buildOperationalEvent({
        actorClass: 'system',
        operation: 'operations.demo',
        outcome: 'succeeded',
        errorCode: 'demo_failed',
      }),
    ).toThrow(/only valid on a failed outcome/i)
  })

  it('drops sensitive detail keys and redacts secret values', () => {
    const event = buildOperationalEvent({
      actorClass: 'operator',
      operation: 'operations.backup.failed',
      outcome: 'failed',
      errorCode: 'backup_failed',
      detail: {
        password: 'hunter2',
        recipientEmail: 'someone@example.com',
        note: 'connecting with token abc123def456 failed',
        attempts: 2,
      },
    })
    const serialized = JSON.stringify(event.detail)
    expect(serialized).not.toContain('hunter2')
    expect(serialized).not.toContain('someone@example.com')
    expect(serialized).not.toContain('abc123def456')
    expect(event.detail).toMatchObject({ attempts: 2 })
  })

  it('generates distinct correlation ids', () => {
    const ids = new Set(Array.from({ length: 50 }, () => newCorrelationId()))
    expect(ids.size).toBe(50)
  })
})
