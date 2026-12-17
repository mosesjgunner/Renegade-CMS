import type { SocialNetwork } from './contracts'

/**
 * ACQ-01G: the operator-facing network reference salvaged from the
 * retired `/social-studio` preview route. The studio's one genuinely
 * unique piece was an at-a-glance table of every network's character
 * limit and delivery posture — including networks with no connected
 * account, which the Command Center's per-account surfaces never show.
 *
 * This table is NOT a second source of truth. Every value is pinned by
 * `tests/unit/acq01g-network-reference.test.ts` against the real
 * capability declarations:
 * - `textLimit` must equal the coded adapter's declared
 *   `capabilities.textLimit` in the worker's ADAPTER_REGISTRY.
 * - `delivery` must match the runtime resolver's declared posture in
 *   provider-runtime (`socialProviderAdapters` + `socialProviderFor`):
 *   a network the roster declares as manual handoff whose coded
 *   adapter exists is `connection-gated` — it delivers by API only for
 *   a connection that has earned it (CSI-03), and is an honest manual
 *   handoff otherwise. Drift in either declaration fails the test.
 */
export type NetworkDeliveryPosture = 'live' | 'connection-gated' | 'manual-handoff' | 'unavailable'

export interface NetworkReferenceEntry {
  network: SocialNetwork
  displayName: string
  /** Coded adapter's declared character ceiling; null means no fixed limit. */
  textLimit: number | null
  delivery: NetworkDeliveryPosture
  note?: string
}

export const NETWORK_REFERENCE: readonly NetworkReferenceEntry[] = [
  { network: 'bluesky', displayName: 'Bluesky', textLimit: 300, delivery: 'live' },
  { network: 'mastodon', displayName: 'Mastodon', textLimit: 500, delivery: 'live' },
  {
    network: 'x',
    displayName: 'X',
    textLimit: 280,
    delivery: 'connection-gated',
    note: '280 characters on the standard tier.',
  },
  { network: 'threads', displayName: 'Threads', textLimit: 500, delivery: 'connection-gated' },
  {
    network: 'facebook',
    displayName: 'Facebook',
    textLimit: 63206,
    delivery: 'connection-gated',
  },
  {
    network: 'instagram',
    displayName: 'Instagram',
    textLimit: 2200,
    delivery: 'connection-gated',
  },
  {
    network: 'linkedin',
    displayName: 'LinkedIn',
    textLimit: 3000,
    delivery: 'connection-gated',
  },
  { network: 'tiktok', displayName: 'TikTok', textLimit: 2200, delivery: 'connection-gated' },
  {
    network: 'youtube',
    displayName: 'YouTube',
    textLimit: 5000,
    delivery: 'connection-gated',
    note: 'Publishing also requires installation-level enablement.',
  },
  { network: 'pinterest', displayName: 'Pinterest', textLimit: 500, delivery: 'live' },
  { network: 'telegram', displayName: 'Telegram', textLimit: 4096, delivery: 'live' },
  { network: 'discord', displayName: 'Discord', textLimit: 2000, delivery: 'live' },
  {
    network: 'activitypub',
    displayName: 'ActivityPub',
    textLimit: 500,
    delivery: 'unavailable',
    note: 'Declared unavailable in the runtime roster; Mastodon accounts cover the fediverse.',
  },
  {
    network: 'manual',
    displayName: 'Manual destination',
    textLimit: null,
    delivery: 'manual-handoff',
    note: 'No adapter publish path; the operator posts by hand.',
  },
]

export const networkDeliveryLabel = (delivery: NetworkDeliveryPosture): string => {
  switch (delivery) {
    case 'live':
      return 'Live API'
    case 'connection-gated':
      return 'API with a verified connection · manual handoff otherwise'
    case 'manual-handoff':
      return 'Manual handoff'
    case 'unavailable':
      return 'Unavailable'
  }
}
