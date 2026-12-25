import {
  AcquisitionLinks,
  Campaigns,
  ExternalPosts,
  LinkHubs,
  LinkHubTiles,
  SocialAccounts,
  SocialActionIntents,
  SocialApiSpend,
  SocialCalendarEntries,
  SocialConversations,
  SocialDrafts,
  SocialExternalParticipants,
  SocialInboundEvents,
  SocialInboxAiSuggestions,
  SocialInboxAudit,
  SocialInboxReadStates,
  SocialInboxSettings,
  SocialInboxViews,
  SocialInteractionItems,
  SocialNetworkVariants,
  SocialPublishAttempts,
  SocialQueueItems,
  SocialSavedQueries,
  SocialSavedReplies,
  SocialSyncCheckpoints,
  SocialWhatsAppOptIns,
  SocialWhatsAppTemplates,
  SocialWorkItems,
  SocialAccountGroups,
  SocialReviewComments,
  SocialListeningStreams,
  SocialListeningObservations,
  SocialListeningAlerts,
  SocialMetricSnapshots,
  SocialAnalyticsReports,
  SocialAnalyticsSettings,
  SocialAdvocacyItems,
  SocialAdvocacyEnrollments,
  SocialAdvocacyShares,
  SocialAdvocacyHandoffs,
  SocialAdvocacySettings,
  SocialReleaseSettings,
} from '../../collections/Social'
import type { DomainDefinition } from '../core/payload-domains'
import { socialTasks } from './tasks'

export const socialDomain: DomainDefinition = {
  id: 'social',
  collections: [
    SocialAccounts,
    SocialDrafts,
    SocialNetworkVariants,
    SocialQueueItems,
    SocialPublishAttempts,
    ExternalPosts,
    Campaigns,
    SocialCalendarEntries,
    SocialWorkItems,
    SocialSavedQueries,
    SocialApiSpend,
    AcquisitionLinks,
    LinkHubs,
    LinkHubTiles,
    SocialInboundEvents,
    SocialExternalParticipants,
    SocialConversations,
    SocialInteractionItems,
    SocialActionIntents,
    SocialSyncCheckpoints,
    SocialInboxReadStates,
    SocialSavedReplies,
    SocialInboxViews,
    SocialInboxSettings,
    SocialInboxAudit,
    // SOI-08: AI-assist suggestions belong to the social module
    // with the rest of the inbox family.
    SocialInboxAiSuggestions,
    // WhatsApp slice: opt-in records and synced templates belong
    // to the social module with the rest of the inbound family.
    SocialWhatsAppOptIns,
    SocialWhatsAppTemplates,
    // SOI-06: composer account groups and draft review comments
    // belong to the social module with the rest of the publishing
    // family.
    SocialAccountGroups,
    SocialReviewComments,
    // SOI-07: listening streams, observations and alerts belong
    // to the social module with the rest of the inbound family.
    SocialListeningStreams,
    SocialListeningObservations,
    SocialListeningAlerts,
    // SOI-09: metric snapshots, saved reports / weekly summaries
    // and per-site analytics settings belong to the social module
    // with the rest of the operations family.
    SocialMetricSnapshots,
    SocialAnalyticsReports,
    SocialAnalyticsSettings,
    // SOI-10: the advocacy library, enrollments, recorded shares,
    // handoffs and settings belong to the social module with the
    // rest of the operations family.
    SocialAdvocacyItems,
    SocialAdvocacyEnrollments,
    SocialAdvocacyShares,
    SocialAdvocacyHandoffs,
    SocialAdvocacySettings,
    // SOI-12: per-site release settings (demo mode, kill switch,
    // onboarding state, schedule/retention/alert-cap defaults)
    // belong to the social module with the rest of the operations
    // family — a Lean install registers none of it.
    SocialReleaseSettings,
  ],
  tasks: socialTasks,
}
