import { describe, expect, it } from 'vitest'

import {
  classifyWhatsAppBillable,
  maskPhoneNumber,
  renderTemplateBody,
  templateParameterCount,
  WHATSAPP_FREE_SERVICE_REPLIES_PER_MONTH,
  whatsappKeywordKind,
  whatsappWindowExpiresAt,
  whatsappWindowState,
} from '../../src/modules/social/whatsapp-rules'

/**
 * WhatsApp slice — pure rules (pre-clear adopted 2026-12-19):
 * the 24-hour window, phone masking, opt-in keywords, template
 * rendering, and per-message billable classification.
 */

describe('whatsapp window rules', () => {
  it('opens a 24-hour window from the last inbound message', () => {
    expect(whatsappWindowExpiresAt('2026-12-20T10:00:00.000Z')).toBe('2026-12-21T10:00:00.000Z')
  })

  it('reads an unrecorded window as closed, never open', () => {
    const state = whatsappWindowState(null, new Date('2026-12-20T10:00:00.000Z'))
    expect(state).toEqual({ open: false, expiresAt: null, msRemaining: 0 })
  })

  it('reads an expired window as closed and a live window as open with time left', () => {
    const now = new Date('2026-12-20T12:00:00.000Z')
    expect(whatsappWindowState('2026-12-20T11:00:00.000Z', now).open).toBe(false)
    const open = whatsappWindowState('2026-12-21T12:00:00.000Z', now)
    expect(open.open).toBe(true)
    expect(open.msRemaining).toBe(24 * 60 * 60 * 1000)
  })
})

describe('phone masking', () => {
  it('keeps only the last four digits', () => {
    expect(maskPhoneNumber('15551234567')).toBe('•••••••4567')
    expect(maskPhoneNumber('+1 (555) 123-4567')).toBe('•••••••4567')
  })

  it('masks short values whole', () => {
    expect(maskPhoneNumber('123')).toBe('••••')
    expect(maskPhoneNumber('')).toBe('••••')
  })
})

describe('opt-in keywords', () => {
  it('matches whole-body stop keywords case-insensitively', () => {
    for (const body of ['STOP', 'stop', ' Unsubscribe ', 'END', 'quit', 'StopAll', 'CANCEL'])
      expect(whatsappKeywordKind(body)).toBe('stop')
  })

  it('matches whole-body start keywords', () => {
    for (const body of ['START', 'yes', 'UNSTOP', 'subscribe'])
      expect(whatsappKeywordKind(body)).toBe('start')
  })

  it('never treats a sentence containing a keyword as an opt-out', () => {
    expect(whatsappKeywordKind('please stop sending me the wrong order')).toBeNull()
    expect(whatsappKeywordKind('yes please, send the invoice')).toBeNull()
    expect(whatsappKeywordKind('hello')).toBeNull()
  })
})

describe('template rendering', () => {
  it('counts positional parameters', () => {
    expect(templateParameterCount('Hi {{1}}, order {{2}} shipped')).toBe(2)
    expect(templateParameterCount('No parameters here')).toBe(0)
    expect(templateParameterCount('{{ 1 }} and {{1}} again')).toBe(1)
  })

  it('substitutes parameters and leaves missing ones visible', () => {
    expect(renderTemplateBody('Hi {{1}}, order {{2}} shipped', ['Jo', 'A-9'])).toBe(
      'Hi Jo, order A-9 shipped',
    )
    expect(renderTemplateBody('Hi {{1}}, order {{2}} shipped', ['Jo'])).toBe(
      'Hi Jo, order {{2}} shipped',
    )
  })
})

describe('billable classification', () => {
  it('always bills a template at the template rate', () => {
    const result = classifyWhatsAppBillable({ kind: 'template', monthServiceReplies: 0 })
    expect(result).toMatchObject({ billable: true, category: 'template-message' })
    expect(result.estimatedUsd).toBeGreaterThan(0)
  })

  it('keeps service replies free inside the monthly free tier', () => {
    const result = classifyWhatsAppBillable({
      kind: 'service-reply',
      monthServiceReplies: WHATSAPP_FREE_SERVICE_REPLIES_PER_MONTH - 1,
    })
    expect(result).toEqual(expect.objectContaining({ billable: false, estimatedUsd: 0 }))
  })

  it('bills service replies past the free tier at the service rate', () => {
    const result = classifyWhatsAppBillable({
      kind: 'service-reply',
      monthServiceReplies: WHATSAPP_FREE_SERVICE_REPLIES_PER_MONTH,
    })
    expect(result).toMatchObject({ billable: true, category: 'service-reply' })
    expect(result.estimatedUsd).toBeGreaterThan(0)
  })

  it('honors owner rate overrides', () => {
    expect(
      classifyWhatsAppBillable({ kind: 'template', monthServiceReplies: 0, templateRateUsd: 0.01 })
        .estimatedUsd,
    ).toBe(0.01)
  })
})
