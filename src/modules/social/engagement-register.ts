import { registerEngagementAdapter } from './engagement'
import { blueskyEngagementAdapter, registerBlueskyEngagement } from './engagement-bluesky'
import { mastodonEngagementAdapter, registerMastodonEngagement } from './engagement-mastodon'
import { youtubeEngagementAdapter, registerYouTubeEngagement } from './engagement-youtube'
import {
  facebookEngagementAdapter,
  instagramEngagementAdapter,
  registerMetaEngagement,
} from './engagement-meta'
import { telegramEngagementAdapter, registerTelegramEngagement } from './engagement-telegram'
import { discordEngagementAdapter, registerDiscordEngagement } from './engagement-discord'
import { threadsEngagementAdapter, registerThreadsEngagement } from './engagement-threads'
import { linkedinEngagementAdapter, registerLinkedInEngagement } from './engagement-linkedin'
import { pinterestEngagementAdapter } from './engagement-pinterest'
import {
  googleBusinessEngagementAdapter,
  registerGoogleBusinessEngagement,
} from './engagement-google'

/**
 * SOI-03/SOI-04 — engagement registration (side-effect module,
 * imported by the social tasks module and the admin inbound
 * route so every runtime surface sees the same registry).
 *
 * Registers, per network: the engagement adapter (reply /
 * moderation / reconciliation, plus SOI-04's private replies
 * and reactions where documented), the poll sources (SOI-02
 * engine), and — for Meta and Telegram — the webhook
 * normalizers (SOI-02 projection). Registration is idempotent
 * (the registries are keyed maps), so importing this module
 * more than once is harmless.
 *
 * Deliberately NOT registered: X inbound (paid reads stay off
 * until the owner-set hard cap + spend ledger exist — Q2 as
 * adopted 2026-12-18; SOI-13A assisted transport carries X),
 * TikTok inbound (assisted-only until Business API entitlement
 * — Q5), and WhatsApp (SOI-11 optional track — Q4 split).
 * Intents on those networks settle honestly as
 * adapter-not-registered / undocumented instead of being faked.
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
registerEngagementAdapter(telegramEngagementAdapter)
registerTelegramEngagement()
registerEngagementAdapter(discordEngagementAdapter)
registerDiscordEngagement()
registerEngagementAdapter(threadsEngagementAdapter)
registerThreadsEngagement()
registerEngagementAdapter(linkedinEngagementAdapter)
registerLinkedInEngagement()
registerEngagementAdapter(pinterestEngagementAdapter)
registerEngagementAdapter(googleBusinessEngagementAdapter)
registerGoogleBusinessEngagement()
