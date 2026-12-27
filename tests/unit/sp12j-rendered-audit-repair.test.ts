import { describe, expect, it } from 'vitest'
import {
  attachRenderedAuditRepairs,
  isLocalRepairHref,
} from '@/modules/public/rendered-audit-repair'
import type { RenderedAuditIssue } from '@/modules/public/discovery-audit'

const url = 'https://example.test/visit'
const issue: RenderedAuditIssue = {
  url,
  ruleId: 'DISC-05-HEADING-HIERARCHY',
  ruleVersion: '1.1.0',
  severity: 'warning',
  evidence: 'Heading gap',
  repairTarget: 'body',
}
const document = (collection: string, entityId: string, canonicalUrl = url) => ({
  canonicalUrl,
  revisions: { collection, entityId, publishedRevisionId: null, presentationRevisionId: null },
})

describe('SP-12J rendered finding repairs', () => {
  it('maps canonical published layout and content IDs to native editor routes', () => {
    expect(attachRenderedAuditRepairs([issue], [document('page-layouts', '42')])[0].repairUrl).toBe(
      '/builder/42',
    )
    expect(attachRenderedAuditRepairs([issue], [document('content', '42')])[0].repairUrl).toBe(
      '/admin/collections/content/42',
    )
  })
  it('does not guess a route for unknown, unsafe, unrelated or ambiguous records', () => {
    for (const docs of [
      [],
      [document('users', '42')],
      [document('page-layouts', '../admin')],
      [document('content', '42', 'https://example.test/private')],
      [document('content', '42'), document('page-layouts', '43')],
    ]) {
      expect(attachRenderedAuditRepairs([issue], docs)[0].repairUrl).toBeUndefined()
    }
  })
})

it('refuses nonlocal, legacy and browser-normalized hostile repair links', () => {
  for (const value of [
    'body',
    'https://evil.test',
    '//evil.test',
    '/\\evil.test',
    '/\t/evil.test',
    'javascript:alert(1)',
    null,
  ]) {
    expect(isLocalRepairHref(value)).toBe(false)
  }
  expect(isLocalRepairHref('/builder/123')).toBe(true)
  expect(isLocalRepairHref('/admin/redirects')).toBe(true)
})
