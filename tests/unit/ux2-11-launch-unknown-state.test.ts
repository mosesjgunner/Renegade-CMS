import { describe, expect, it } from 'vitest'

import { computeLaunchState } from '../../src/modules/site-health/contracts'

/**
 * UX2-11 site-health journey proof (gate level).
 *
 * Before: computeLaunchState only treated a check in state
 * 'attention' as needing the owner. A check in state 'unknown' —
 * e.g. the sitemap read failed in buildLaunchReport — left the
 * report at 'ready', and the Launch Control Center banner then
 * claimed "The automated checks pass" for a check that never ran.
 * A failed read is not "healthy".
 *
 * After: an unknown check yields 'attention', never 'ready';
 * 'blocked' still wins over everything.
 */
describe('UX2-11 launch gate — unknown is distinguishable from healthy', () => {
  it('an unknown check is not ready', () => {
    expect(computeLaunchState({ findings: [], checks: [{ state: 'unknown' }] }).state).toBe(
      'attention',
    )
  })

  it('all checks passing with no findings is ready', () => {
    expect(computeLaunchState({ findings: [], checks: [{ state: 'pass' }] }).state).toBe('ready')
  })

  it('a blocking finding still blocks even when a check is unknown', () => {
    expect(
      computeLaunchState({
        findings: [{ severity: 'publication_blocking', status: 'open' }],
        checks: [{ state: 'unknown' }],
      }).state,
    ).toBe('blocked')
  })
})
