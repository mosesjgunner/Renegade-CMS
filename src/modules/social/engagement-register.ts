import { registerEngagementAdapter } from './engagement'
import { blueskyEngagementAdapter, registerBlueskyEngagement } from './engagement-bluesky'
import { mastodonEngagementAdapter, registerMastodonEngagement } from './engagement-mastodon'
import { youtubeEngagementAdapter, registerYouTubeEngagement } from './engagement-youtube'
import {
  facebookEngagementAdapter,
  instagramEngagementAdapter,
  registerMetaEngagement,
} from './engagement-meta'

/**
 * SOI-03 — tranche-one engagement registration (side-effect
 * module, imported by the social tasks module and the admin
 * inbound route so every runtime surface sees the same registry).
 *
 * Registers, per network: the engagement adapter (reply /
 * moderation / reconciliation), the poll sources (SOI-02 engine),
 * and — for Meta — the webhook normalizers (SOI-02 projection).
 * Registration is idempotent (the registries are keyed maps), so
 * importing this module more than once is harmless.
 */

registerEngagementAdapter(blueskyEngagementAdapter)
registerBlueskyEngagement()
registerEngagementAdapter(mastodonEngagementAdapter)
registerMastodonEngagement()
registerEngagementAdapter(youtubeEngagementAdapter)
registerYouTubeEngagement()
registerEngagementAdapter(facebookEngagementAdapter)
registerEngagementAdapter(instagramEngagementAdapter)
registerMetaEngagement()
