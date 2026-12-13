import { describe, expect, it } from 'vitest'
import {
  AUTOMATION_SOURCE_STATUS_COPY,
  automationSourceStatus,
  CONFIRMED_SUBSCRIPTION_TRIGGER,
  COMMERCE_EVENT_TRIGGER,
  FIRST_PAID_MEMBERSHIP_EVENT,
  FORM_ACTION_TRIGGER,
  PAID_SHOP_ORDER_EVENT,
} from '../../src/modules/audience/automation-sources'

const confirmed = {
  trigger: { type: CONFIRMED_SUBSCRIPTION_TRIGGER },
  status: 'active',
  requiresApproval: true,
}

describe('V1-23 automation source status', () => {
  it.each([
    'form-action',
    'published-content',
    'release-published',
    'anniversary',
    'community-event',
    'commerce-event',
    'unknown',
  ])('does not represent a saved %s definition as connected', (type) => {
    const status = automationSourceStatus({
      ...confirmed,
      trigger: { type },
      approvedAt: '2026-12-11T00:00:00.000Z',
    })
    expect(status).toBe('not-connected')
    expect(AUTOMATION_SOURCE_STATUS_COPY[status]).toBe('No connected event source')
  })

  it('distinguishes active, approval, and paused definitions for the wired source', () => {
    expect(automationSourceStatus(confirmed)).toBe('approval-required')
    expect(automationSourceStatus({ ...confirmed, status: 'paused' })).toBe('not-active')
    expect(automationSourceStatus({ ...confirmed, approvedAt: '2026-12-11' })).toBe('connected')
    expect(automationSourceStatus({ ...confirmed, requiresApproval: false })).toBe('connected')
  })

  it('requires an explicit form binding and a dated approval', () => {
    const form = { ...confirmed, trigger: { type: FORM_ACTION_TRIGGER, formId: 'form-a' } }
    expect(automationSourceStatus({ ...form, requiresApproval: false })).toBe('approval-required')
    expect(automationSourceStatus({ ...form, approvedAt: 'not-a-date' })).toBe('approval-required')
    expect(automationSourceStatus({ ...form, approvedAt: '2026-12-11T00:00:00Z' })).toBe(
      'form-connected',
    )
  })

  it('requires the exact paid membership event, a plan revision, and a dated approval', () => {
    const trigger = {
      type: COMMERCE_EVENT_TRIGGER,
      event: FIRST_PAID_MEMBERSHIP_EVENT,
      planRevisionId: 'plan-a',
    }
    expect(automationSourceStatus({ ...confirmed, trigger, requiresApproval: false })).toBe(
      'approval-required',
    )
    expect(
      automationSourceStatus({ ...confirmed, trigger, approvedAt: '2026-12-11T00:00:00Z' }),
    ).toBe('membership-connected')
    expect(
      automationSourceStatus({
        ...confirmed,
        trigger: { ...trigger, event: 'abandoned' },
        approvedAt: '2026-12-11T00:00:00Z',
      }),
    ).toBe('not-connected')
    expect(
      automationSourceStatus({
        ...confirmed,
        trigger: { ...trigger, planRevisionId: '' },
        approvedAt: '2026-12-11T00:00:00Z',
      }),
    ).toBe('not-connected')
  })

  it('only connects a shop purchase with one selected product and dated approval', () => {
    const trigger = {
      type: COMMERCE_EVENT_TRIGGER,
      event: PAID_SHOP_ORDER_EVENT,
      productId: 'product-a',
    }
    const approvedAt = '2026-12-11T00:00:00Z'
    expect(automationSourceStatus({ ...confirmed, trigger })).toBe('approval-required')
    expect(automationSourceStatus({ ...confirmed, trigger, approvedAt })).toBe('purchase-connected')
    expect(
      automationSourceStatus({
        ...confirmed,
        trigger: { ...trigger, productId: '' },
        approvedAt,
      }),
    ).toBe('not-connected')
  })

  it('treats malformed source data as disconnected', () => {
    expect(automationSourceStatus({ ...confirmed, trigger: null })).toBe('not-connected')
    expect(automationSourceStatus({ ...confirmed, trigger: 'confirmed-subscription' })).toBe(
      'not-connected',
    )
  })
})
