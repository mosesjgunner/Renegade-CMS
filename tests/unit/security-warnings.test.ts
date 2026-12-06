import { describe, expect, it } from 'vitest'

import { deriveSecurityWarnings } from '../../src/modules/admin/security-warnings'
import { mergeSecurityEvents } from '../../src/modules/operations/security-events'

describe('deriveSecurityWarnings', () => {
  it('returns no warnings for a healthy posture', () => {
    expect(
      deriveSecurityWarnings({
        ownerPasskeyCount: 2,
        unusedRecoveryCodes: 10,
        failedAuthLast24h: 0,
      }),
    ).toEqual([])
  })

  it('warns when the owner has fewer than two passkeys', () => {
    const warnings = deriveSecurityWarnings({
      ownerPasskeyCount: 1,
      unusedRecoveryCodes: 10,
      failedAuthLast24h: 0,
    })
    expect(warnings.map((warning) => warning.id)).toEqual(['owner-passkeys'])
  })

  it('warns when no unused recovery codes remain', () => {
    const warnings = deriveSecurityWarnings({
      ownerPasskeyCount: 3,
      unusedRecoveryCodes: 0,
      failedAuthLast24h: 0,
    })
    expect(warnings.map((warning) => warning.id)).toEqual(['recovery-codes'])
  })

  it('warns at exactly five failed-auth events in 24h, not four', () => {
    expect(
      deriveSecurityWarnings({
        ownerPasskeyCount: 2,
        unusedRecoveryCodes: 1,
        failedAuthLast24h: 4,
      }),
    ).toEqual([])
    const warnings = deriveSecurityWarnings({
      ownerPasskeyCount: 2,
      unusedRecoveryCodes: 1,
      failedAuthLast24h: 5,
    })
    expect(warnings.map((warning) => warning.id)).toEqual(['failed-auth'])
    expect(warnings[0].message).toContain('5 failed sign-in events')
  })

  it('combines all three warnings', () => {
    const warnings = deriveSecurityWarnings({
      ownerPasskeyCount: 0,
      unusedRecoveryCodes: 0,
      failedAuthLast24h: 9,
    })
    expect(warnings.map((warning) => warning.id)).toEqual([
      'owner-passkeys',
      'recovery-codes',
      'failed-auth',
    ])
  })
})

describe('mergeSecurityEvents', () => {
  it('merges newest-first across sources and paginates', () => {
    const staff = [
      {
        source: 'staff' as const,
        event: 'a',
        actor: 'u1',
        credentialId: null,
        at: '2026-01-01T03:00:00Z',
      },
      {
        source: 'staff' as const,
        event: 'b',
        actor: 'u1',
        credentialId: null,
        at: '2026-01-01T01:00:00Z',
      },
    ]
    const member = [
      {
        source: 'member' as const,
        event: 'c',
        actor: 'm1',
        credentialId: null,
        at: '2026-01-01T02:00:00Z',
      },
    ]
    const page = mergeSecurityEvents(staff, member, 2, 0)
    expect(page.total).toBe(3)
    expect(page.events.map((event) => event.event)).toEqual(['a', 'c'])
    expect(mergeSecurityEvents(staff, member, 2, 2).events.map((event) => event.event)).toEqual([
      'b',
    ])
  })
})
