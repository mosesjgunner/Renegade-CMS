/**
 * ACQ-01G — the network reference salvaged from the retired
 * `/social-studio` preview route is pinned to the real capability
 * declarations, so the operator-facing table can never drift into the
 * studio's failure mode (a static, partly-wrong hand-written table).
 *
 * Two pins:
 * 1. Every entry's text limit equals the coded adapter's declared
 *    `capabilities.textLimit` in the worker's ADAPTER_REGISTRY.
 * 2. Every entry's delivery posture equals the posture the runtime
 *    resolver declares in provider-runtime: a roster-declared live
 *    network is `live`; a roster-declared unavailable network is
 *    `unavailable`; a roster-declared manual-handoff network with a
 *    coded adapter is `connection-gated` (CSI-03 promotion), and one
 *    without is `manual-handoff`; a network absent from the roster
 *    resolves through its registry adapter's own mode.
 */
import { describe, expect, it } from 'vitest'

import type { SocialNetwork } from '../../src/modules/social/contracts'
import {
  NETWORK_REFERENCE,
  networkDeliveryLabel,
  type NetworkDeliveryPosture,
} from '../../src/modules/social/network-reference'
import { socialProviderAdapters } from '../../src/modules/social/provider-runtime'
import { ADAPTER_REGISTRY } from '../../src/modules/social/worker'

const ALL_NETWORKS: readonly SocialNetwork[] = [
  'facebook',
  'instagram',
  'x',
  'threads',
  'linkedin',
  'tiktok',
  'youtube',
  'bluesky',
  'mastodon',
  'pinterest',
  'activitypub',
  'telegram',
  'discord',
  'manual',
]

const expectedPosture = (network: SocialNetwork): NetworkDeliveryPosture => {
  const declared = socialProviderAdapters.find((adapter) => adapter.network === network)
  if (declared?.mode === 'live') return 'live'
  if (declared?.mode === 'unavailable') return 'unavailable'
  if (declared?.mode === 'manual-handoff') {
    const registered = ADAPTER_REGISTRY[network] as { publish?: unknown } | undefined
    return typeof registered?.publish === 'function' ? 'connection-gated' : 'manual-handoff'
  }
  const registered = ADAPTER_REGISTRY[network]
  return registered.mode === 'live' ? 'live' : 'manual-handoff'
}

describe('ACQ-01G network reference (salvaged from /social-studio)', () => {
  it('covers every SocialNetwork exactly once', () => {
    expect(NETWORK_REFERENCE.map((entry) => entry.network).sort()).toEqual([...ALL_NETWORKS].sort())
  })

  it('pins every text limit to the coded adapter declaration', () => {
    for (const entry of NETWORK_REFERENCE) {
      expect(
        ADAPTER_REGISTRY[entry.network].capabilities.textLimit,
        `${entry.network} text limit drifted from its adapter`,
      ).toBe(entry.textLimit)
    }
  })

  it('pins every delivery posture to the runtime resolver declaration', () => {
    for (const entry of NETWORK_REFERENCE) {
      expect(entry.delivery, `${entry.network} delivery posture drifted`).toBe(
        expectedPosture(entry.network),
      )
    }
  })

  it('labels every posture for the operator panel', () => {
    for (const entry of NETWORK_REFERENCE) {
      expect(networkDeliveryLabel(entry.delivery).length).toBeGreaterThan(0)
    }
    expect(networkDeliveryLabel('live')).toBe('Live API')
    expect(networkDeliveryLabel('unavailable')).toBe('Unavailable')
  })
})
