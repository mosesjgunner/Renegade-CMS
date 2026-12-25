/**
 * SOI-12 — integrated productization and release: unit proof
 * for the pure release-layer shapes (charter §8 SOI-12; gates
 * A39–A44).
 *
 * - an absent settings row reads as the shipped defaults:
 *   live (not demo), operations running, wizard not completed,
 *   poll 5 minutes, envelope retention 30 days, alert cap 5;
 * - stored values are clamped into the product's safety bounds
 *   when read back, and administrator patches outside the
 *   bounds are refused with a named error;
 * - the onboarding wizard covers exactly the eight charter
 *   topics, each with plain-words body copy;
 * - the capability matrix is stated in the charter §14
 *   vocabulary and NEVER claims live verification: every row's
 *   liveTestedDate is null (A43 is blocked on owner-supplied
 *   accounts), coded operations read `implemented/harness`,
 *   the manual network reads `assisted`, and the Ads row
 *   (SOI-11, off and not built) reads `blocked`;
 * - there is no tier/plan field anywhere in the settings
 *   shape: the $8/$14 enforcement question is an open owner
 *   decision and the software ships ungated.
 */
import { describe, expect, it } from 'vitest'

import {
  ONBOARDING_STEPS,
  RELEASE_DEFAULTS,
  ReleaseError,
  buildCapabilityMatrix,
  settingsFromRow,
  validateReleaseSettingsPatch,
} from '../../src/modules/social/release'

const SITE = 'site-1'

describe('SOI-12 — release settings shape', () => {
  it('reads an absent row as the shipped defaults', () => {
    const view = settingsFromRow(null, SITE)
    expect(view).toEqual({
      siteId: SITE,
      demoModeEnabled: false,
      operationsPaused: false,
      operationsPausedAt: null,
      onboardingCompletedAt: null,
      inboundPollIntervalMinutes: RELEASE_DEFAULTS.inboundPollIntervalMinutes,
      inboundEnvelopeRetentionDays: RELEASE_DEFAULTS.inboundEnvelopeRetentionDays,
      defaultAlertDailyCap: RELEASE_DEFAULTS.defaultAlertDailyCap,
    })
    expect(RELEASE_DEFAULTS).toEqual({
      inboundPollIntervalMinutes: 5,
      inboundEnvelopeRetentionDays: 30,
      defaultAlertDailyCap: 5,
    })
  })

  it('carries no tier or plan field — the software ships ungated', () => {
    const view = settingsFromRow(null, SITE)
    expect(Object.keys(view).join(' ')).not.toMatch(/tier|plan|price|quota/i)
  })

  it('clamps stored values into the safety bounds on read', () => {
    const view = settingsFromRow(
      {
        inboundPollIntervalMinutes: 0,
        inboundEnvelopeRetentionDays: 99999,
        defaultAlertDailyCap: -4,
        demoModeEnabled: true,
        operationsPaused: true,
        operationsPausedAt: '2026-12-25T00:00:00.000Z',
      },
      SITE,
    )
    expect(view.inboundPollIntervalMinutes).toBe(1)
    expect(view.inboundEnvelopeRetentionDays).toBe(3650)
    expect(view.defaultAlertDailyCap).toBe(0)
    expect(view.demoModeEnabled).toBe(true)
    expect(view.operationsPaused).toBe(true)
    expect(view.operationsPausedAt).toBe('2026-12-25T00:00:00.000Z')
  })

  it('accepts an in-bounds patch and refuses out-of-bounds values', () => {
    expect(
      validateReleaseSettingsPatch({
        demoModeEnabled: true,
        inboundPollIntervalMinutes: 15,
        inboundEnvelopeRetentionDays: 7,
        defaultAlertDailyCap: 0,
      }),
    ).toEqual({
      demoModeEnabled: true,
      inboundPollIntervalMinutes: 15,
      inboundEnvelopeRetentionDays: 7,
      defaultAlertDailyCap: 0,
    })
    expect(() => validateReleaseSettingsPatch({ inboundPollIntervalMinutes: 0 })).toThrow(
      ReleaseError,
    )
    expect(() => validateReleaseSettingsPatch({ inboundEnvelopeRetentionDays: 0 })).toThrow(
      /between 1 and 3650/,
    )
    expect(() => validateReleaseSettingsPatch({ defaultAlertDailyCap: 1001 })).toThrow(ReleaseError)
    expect(() => validateReleaseSettingsPatch({ demoModeEnabled: 'yes' })).toThrow(
      /must be a boolean/,
    )
    // Unknown keys are ignored, never stored.
    expect(validateReleaseSettingsPatch({ tier: 'pro' } as never)).toEqual({})
  })
})

describe('SOI-12 — onboarding wizard model', () => {
  it('covers the eight charter topics in order, each with body copy', () => {
    expect(ONBOARDING_STEPS.map((step) => step.id)).toEqual([
      'connect',
      'capabilities',
      'scopes',
      'cost',
      'privacy',
      'diagnostics',
      'app-review',
      'disconnect',
    ])
    for (const step of ONBOARDING_STEPS) {
      expect(step.title.length).toBeGreaterThan(0)
      expect(step.body.length).toBeGreaterThan(40)
    }
  })

  it('states the settled cost and privacy rules in plain words', () => {
    const byId = new Map(ONBOARDING_STEPS.map((step) => [step.id, step.body]))
    expect(byId.get('cost')).toMatch(/no cap, no spend/i)
    expect(byId.get('privacy')).toMatch(/never sends/i)
    expect(byId.get('scopes')).toMatch(/not.*permission/i)
    expect(byId.get('disconnect')).toMatch(/never rerouted/i)
  })
})

describe('SOI-12 — capability matrix honesty (A43/A44)', () => {
  const matrix = buildCapabilityMatrix()
  const byNetwork = new Map(matrix.map((row) => [row.network, row]))

  it('never claims live verification for any row', () => {
    for (const row of matrix) {
      expect(row.liveTestedDate).toBeNull()
      expect(row.publish).not.toBe('live verified')
      expect(row.inbound).not.toBe('live verified')
    }
  })

  it('states coded operations as implemented/harness and manual as assisted', () => {
    expect(byNetwork.get('bluesky')?.publish).toBe('implemented/harness')
    expect(byNetwork.get('mastodon')?.inbound).toBe('implemented/harness')
    expect(byNetwork.get('manual')?.publish).toBe('assisted')
    expect(byNetwork.get('whatsapp')?.inbound).toBe('implemented/harness')
    expect(byNetwork.get('google-business')?.inbound).toBe('implemented/harness')
  })

  it('marks Ads (SOI-11) blocked — off and not built, nothing faked', () => {
    const ads = byNetwork.get('ads')
    expect(ads?.publish).toBe('blocked')
    expect(ads?.inbound).toBe('blocked')
    expect(ads?.limitations).toMatch(/SOI-11 is OFF/)
  })

  it('names an account type for every row', () => {
    for (const row of matrix) expect(row.accountType.length).toBeGreaterThan(0)
  })
})
