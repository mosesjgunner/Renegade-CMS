import { youtubeUploadSettings } from '../modules/social/adapters/youtube'
import {
  ACQUISITION_DESTINATION_TYPES,
  ACQUISITION_GOAL_KINDS,
  ACQUISITION_PLACEMENTS,
} from '../modules/social/acquisition'
import { ValidationError, type CollectionConfig } from 'payload'

import { ownerFields } from './canonical-shared'
import {
  operatorSiteCreateAccess,
  operatorSiteReadAccess,
  operatorSiteUpdateAccess,
  operatorRelatedSiteAccess,
} from '../modules/operations/operator-grants'

const states = [
  'draft',
  'review',
  'approved',
  'queued',
  'scheduled',
  'paused',
  'publishing',
  'manual-handoff',
  'unknown',
  'published',
  'partially-published',
  'failed',
  'cancelled',
  'deletion-requested',
]
const networks = [
  'activitypub',
  'mastodon',
  'bluesky',
  'x',
  'threads',
  'facebook',
  'instagram',
  'linkedin',
  'youtube',
  'tiktok',
  'pinterest',
  'telegram',
  'discord',
  // SOI-04: Google Business Profile is an extended channel
  // (reviews), adopted into SOI-04 by the Q4 split ruling
  // (2026-12-18). The enum value ships with its additive
  // migration in the same delivery.
  'google-business',
  // WhatsApp slice (adopted 2026-12-18/19, built stacked on
  // SOI-05): WhatsApp Business is an extended channel (private
  // conversations via the owner's own Cloud API connection).
  // The enum value ships with its additive migration in the
  // same delivery.
  'whatsapp',
  'manual',
]
const base = (slug: string, title: string): CollectionConfig => ({
  slug,
  admin: { useAsTitle: title, group: 'Social Studio' },
  access: {
    create: operatorSiteCreateAccess,
    delete: operatorSiteReadAccess,
    read: operatorSiteReadAccess,
    update: operatorSiteUpdateAccess,
  },
  fields: [],
})

export const SocialAccounts: CollectionConfig = {
  ...base('social-accounts', 'displayName'),
  fields: [
    ...ownerFields(),
    { name: 'displayName', type: 'text', required: true },
    { name: 'network', type: 'select', required: true, options: networks },
    {
      name: 'actorType',
      type: 'select',
      required: true,
      options: ['site', 'publication', 'space'],
    },
    { name: 'externalAccountId', type: 'text', required: true },
    {
      name: 'capabilityState',
      type: 'select',
      required: true,
      defaultValue: 'manual-handoff',
      options: ['available', 'limited', 'approval-required', 'manual-handoff', 'unavailable'],
    },
    {
      name: 'capabilities',
      type: 'json',
      required: true,
      defaultValue: {},
      admin: {
        description:
          'Provider-declared capabilities only; this is not a promise of every network feature.',
      },
    },
    {
      name: 'credentialHealth',
      type: 'select',
      defaultValue: 'not-configured',
      // CSI-03: `unverified` is the honest state for credentials that
      // were supplied but never proven against the provider's identity
      // endpoint (or whose provider offers no verification route). It
      // must never be presented as, or upgraded silently to, `healthy`.
      options: ['healthy', 'expiring', 'expired', 'revoked', 'unverified', 'not-configured'],
    },
    { name: 'credentialExpiresAt', type: 'date' },
    {
      name: 'connectionReference',
      type: 'text',
      // SOC-SEC-1 (Red F-1): the reference is a credential envelope. It is
      // read server-side only (overrideAccess reads in the executor and
      // account routes) and must never be returned by the API — the same
      // protection the POD credential envelopes already carry.
      access: { read: () => false },
      admin: {
        description: 'Encrypted credential envelope; never display or store plaintext secrets.',
      },
    },
    { name: 'lastVerifiedAt', type: 'date' },
    {
      name: 'deliveryTransport',
      type: 'select',
      defaultValue: 'assisted',
      options: ['assisted', 'direct-api', 'managed-api'],
      admin: {
        description:
          'SOI-13A: how actions reach the provider for this account. `assisted` (default) is the operator-performed handoff — zero provider API consumption, completions are operator-reported. `direct-api` is the CSI-03 verified-connection path and requires explicit consent below. `managed-api` is disabled until a commercial authorization exists; selecting it routes nothing.',
      },
    },
    {
      name: 'transportBudget',
      type: 'json',
      admin: {
        description:
          'SOI-13A.6: direct-api budget posture { monthlyCapUsd, emergencyStop }. Estimates are recorded in social-api-spend before use; the cap is enforced at routing time.',
      },
    },
    {
      name: 'directConsentAt',
      type: 'date',
      admin: {
        description:
          'SOI-13A.6: when an operator explicitly consented to automated direct-api actions for this account. Absent means direct routing refuses.',
      },
    },
    {
      name: 'directConsentBy',
      type: 'relationship',
      relationTo: 'users',
      admin: { description: 'The operator who granted direct-api consent.' },
    },
    {
      name: 'queueSlots',
      type: 'json',
      admin: {
        description:
          'SOI-06: this account’s weekly posting slots for next-slot scheduling: { timeZone, slots: [{ weekday: 0-6 (Sunday first), time: "HH:MM" }] }. Slot times are wall-clock in the named IANA timezone and resolve DST-correctly. Empty means no slot schedule; explicit-time scheduling is unaffected.',
      },
    },
    {
      name: 'diagnostics',
      type: 'json',
      admin: {
        description:
          'Connection, credential, and provider diagnostics. Secrets are never stored here.',
      },
    },
  ],
  indexes: [{ fields: ['site', 'network', 'externalAccountId'], unique: true }],
}
export const SocialDrafts: CollectionConfig = {
  ...base('social-drafts', 'title'),
  fields: [
    ...ownerFields(),
    { name: 'title', type: 'text', required: true },
    { name: 'sourceContent', type: 'relationship', relationTo: 'content' },
    { name: 'sourceRevision', type: 'relationship', relationTo: 'revision-records' },
    { name: 'campaign', type: 'relationship', relationTo: 'campaigns' as never },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'draft',
      options: states,
      access: { create: () => false, update: () => false },
    },
    { name: 'requiresReview', type: 'checkbox', defaultValue: true },
    { name: 'provenance', type: 'json' },
    { name: 'canonicalUrl', type: 'text' },
    { name: 'createdBy', type: 'relationship', relationTo: 'users' },
  ],
}
export const SocialNetworkVariants: CollectionConfig = {
  ...base('social-network-variants', 'label'),
  access: operatorRelatedSiteAccess('draft.site', 'social-drafts'),
  fields: [
    {
      name: 'draft',
      type: 'relationship',
      relationTo: 'social-drafts' as never,
      required: true,
      index: true,
    },
    {
      name: 'account',
      type: 'relationship',
      relationTo: 'social-accounts' as never,
      required: true,
      index: true,
    },
    { name: 'label', type: 'text', required: true },
    { name: 'network', type: 'select', required: true, options: networks },
    {
      name: 'placement',
      type: 'select',
      options: [...ACQUISITION_PLACEMENTS],
      admin: {
        description:
          'ACQ-01A: how a person can actually reach the destination from this account (charter §4). Unset means unassessed and is treated as unsupported; a placement is a claim about this account at the evidence time, never a global network assumption.',
      },
    },
    {
      name: 'placementEvidenceAt',
      type: 'date',
      admin: {
        description:
          'ACQ-01A: when the placement above was last evidenced for this account. Account capability changes require re-review (ACQ-01D).',
      },
    },
    { name: 'text', type: 'textarea', required: true },
    {
      name: 'aiDistributionProposals',
      type: 'ui',
      admin: {
        components: { Field: '@/modules/admin/AiProposalActionField#AiDistributionActionField' },
      },
    },
    { name: 'linkUrl', type: 'text' },
    { name: 'attachments', type: 'relationship', relationTo: 'media-assets', hasMany: true },
    {
      name: 'youtubeUpload',
      type: 'json',
      validate: (value: unknown) =>
        value == null ||
        Boolean(youtubeUploadSettings(value)) ||
        'Set the destination channel, title, privacy, audience and compliance confirmation.',
      admin: {
        condition: (_, variant) => variant.network === 'youtube',
        description:
          'Optional authorized upload settings. Set channelId, title, privacy (private, unlisted, public), madeForKids (yes or no), and complianceConfirmed (true only after certifying rights and YouTube Community Guidelines compliance). Approve the variant after editing.',
      },
    },
    { name: 'validation', type: 'json', defaultValue: [] },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'draft',
      options: states,
      access: { create: () => false, update: () => false },
    },
    { name: 'approvalHash', access: { create: () => false, update: () => false }, type: 'text' },
    { name: 'approvedAt', access: { create: () => false, update: () => false }, type: 'date' },
    {
      name: 'approvedBy',
      access: { create: () => false, update: () => false },
      type: 'relationship',
      relationTo: 'users',
    },
    {
      // SOI-06 (adopted pre-clear §5): an approval binds content hash +
      // target + visibility. The hash covers the content; these two
      // server-only fields snapshot the target account and the
      // placement (visibility claim) the approval was granted for.
      // The executor and the schedule action compare the live record
      // against this snapshot — any retarget or placement change
      // after approval refuses dispatch until re-approved.
      name: 'approvedAccountId',
      access: { create: () => false, update: () => false },
      type: 'text',
    },
    {
      name: 'approvedPlacement',
      access: { create: () => false, update: () => false },
      type: 'text',
    },
    { name: 'idempotencyKey', type: 'text', required: true, unique: true },
  ],
}
export const SocialQueueItems: CollectionConfig = {
  ...base('social-queue-items', 'idempotencyKey'),
  access: {
    ...operatorRelatedSiteAccess('account.site', 'social-accounts'),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    {
      name: 'variant',
      type: 'relationship',
      relationTo: 'social-network-variants' as never,
      required: true,
      index: true,
    },
    {
      name: 'account',
      type: 'relationship',
      relationTo: 'social-accounts' as never,
      required: true,
      index: true,
    },
    { name: 'scheduledFor', type: 'date', required: true, index: true },
    { name: 'timeZone', type: 'text', required: true },
    { name: 'status', type: 'select', required: true, defaultValue: 'scheduled', options: states },
    { name: 'idempotencyKey', type: 'text', required: true, unique: true },
    { name: 'leaseUntil', type: 'date' },
    { name: 'leaseOwner', type: 'text' },
    { name: 'attemptCount', type: 'number', defaultValue: 0 },
    {
      name: 'nextAttemptAt',
      type: 'date',
      admin: {
        description:
          'Next bounded Payload Job retry, including a provider retry-after when supplied.',
      },
    },
    {
      name: 'deadLetterReason',
      type: 'json',
      admin: {
        description:
          'Terminal provider failure. Reconnect-required and manual-handoff messages explain the required action.',
      },
    },
    { name: 'cancelledAt', type: 'date' },
    {
      name: 'recurrenceIntervalDays',
      type: 'number',
      admin: {
        description:
          'Evergreen recurrence: days between slots in this series. Empty means a one-off queue item.',
      },
    },
    { name: 'recurrenceSeriesKey', type: 'text', index: true },
    { name: 'recurrenceOccurrence', type: 'number' },
    {
      name: 'recurrenceStopAt',
      type: 'date',
      admin: {
        description:
          'SOI-06 (adopted pre-clear §4): evergreen end condition — no occurrence is scheduled after this instant. A series carries a stop date or a max occurrence count (or both); nothing repeats forever by default.',
      },
    },
    {
      name: 'recurrenceMaxOccurrences',
      type: 'number',
      admin: {
        description:
          'SOI-06: evergreen end condition — the series ends once this many occurrences exist. Checked with recurrenceStopAt when the publish path spawns the next occurrence.',
      },
    },
    {
      name: 'handoff',
      type: 'json',
      admin: {
        description:
          'Manual-handoff payload: the approved copy, link and destination an operator posts by hand, plus the operator completion receipt once recorded.',
      },
    },
    {
      name: 'assisted',
      type: 'json',
      admin: {
        description:
          'SOI-13A: assisted-transport session for this item — state (ready/opened/deferred/operator-reported-*), the share package projection, and the append-only action log. Every entry is operator-reported evidence; none of it is a provider receipt.',
      },
    },
  ],
}
export const SocialPublishAttempts: CollectionConfig = {
  ...base('social-publish-attempts', 'idempotencyKey'),
  access: {
    ...operatorRelatedSiteAccess('variant.draft.site', 'social-network-variants'),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    {
      name: 'queueItem',
      type: 'relationship',
      relationTo: 'social-queue-items' as never,
      required: true,
      index: true,
    },
    {
      name: 'variant',
      type: 'relationship',
      relationTo: 'social-network-variants' as never,
      required: true,
    },
    { name: 'idempotencyKey', type: 'text', required: true, index: true },
    { name: 'attemptNumber', type: 'number', required: true },
    {
      name: 'status',
      type: 'select',
      required: true,
      options: ['started', 'published', 'failed', 'unknown'],
    },
    { name: 'request', type: 'json' },
    { name: 'response', type: 'json' },
    { name: 'error', type: 'json' },
    { name: 'startedAt', type: 'date', required: true },
    { name: 'finishedAt', type: 'date' },
  ],
}
export const ExternalPosts: CollectionConfig = {
  ...base('external-posts', 'remoteId'),
  access: {
    ...operatorRelatedSiteAccess('account.site', 'social-accounts'),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    {
      name: 'variant',
      type: 'relationship',
      relationTo: 'social-network-variants' as never,
      required: true,
      unique: true,
    },
    {
      name: 'account',
      type: 'relationship',
      relationTo: 'social-accounts' as never,
      required: true,
    },
    { name: 'remoteId', type: 'text', required: true },
    { name: 'remoteUrl', type: 'text' },
    {
      name: 'deliveryMethod',
      type: 'select',
      required: true,
      defaultValue: 'provider-api',
      options: ['provider-api', 'manual-handoff'],
      admin: {
        description:
          'How this post reached the provider. `provider-api` rows are provider-confirmed deliveries recorded by the executor; `manual-handoff` rows are operator-reported completions of a hand-posted item (CSI-00 A03) and are never provider-verified receipts.',
      },
    },
    {
      name: 'remoteState',
      type: 'select',
      defaultValue: 'published',
      options: ['published', 'deleted', 'tombstoned', 'unknown', 'moderated'],
    },
    { name: 'publishedAt', type: 'date', required: true },
    { name: 'deleteRequestedAt', type: 'date' },
  ],
}
export const Campaigns: CollectionConfig = {
  ...base('campaigns', 'title'),
  indexes: [{ fields: ['site', 'acquisitionKey'], unique: true }],
  fields: [
    ...ownerFields(),
    { name: 'title', type: 'text', required: true },
    { name: 'sourceContent', type: 'relationship', relationTo: 'content' },
    {
      name: 'goalKind',
      type: 'select',
      options: [...ACQUISITION_GOAL_KINDS],
      admin: {
        description:
          'ACQ-01A: the trusted native event this campaign exists to produce (charter §4). Distinct from the fundraising `goal` amount below; a goal is evidenced only by the owning module’s trusted event, never by a client claim.',
      },
    },
    {
      name: 'destinationType',
      type: 'select',
      options: [...ACQUISITION_DESTINATION_TYPES],
      admin: {
        description:
          'ACQ-01A: the kind of first-party destination this campaign sends its audience to. External destinations are not acquisition destinations.',
      },
    },
    {
      name: 'destinationRef',
      type: 'text',
      admin: {
        description:
          'ACQ-01A: the site-local path or record reference named by destinationType. Resolved server-side only; never a caller-supplied external URL.',
      },
    },
    {
      name: 'locale',
      type: 'text',
      admin: {
        description:
          'ACQ-01A: the locale this campaign’s destination and variants are written for.',
      },
    },
    {
      name: 'acquisitionKey',
      type: 'text',
      index: true,
      admin: {
        description:
          'ACQ-01A: stable opaque key (acq_…) tying tracked first-party links back to this campaign. Carries no personal information; unique per site; resolution to the site-local target is server-side (ACQ-01C).',
      },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'draft',
      options: states,
    },
    {
      name: 'visibility',
      type: 'select',
      required: true,
      defaultValue: 'public',
      options: ['public', 'private'],
    },
    { name: 'launchAt', type: 'date' },
    { name: 'startAt', type: 'date' },
    { name: 'endAt', type: 'date' },
    { name: 'timeZone', type: 'text' },
    {
      name: 'goal',
      type: 'json',
      admin: {
        description: 'Canonical goal amount/currency and transparent public progress snapshot.',
      },
    },
    { name: 'goals', type: 'json' },
    { name: 'milestones', type: 'json', defaultValue: [] },
    {
      name: 'updates',
      type: 'json',
      defaultValue: [],
      admin: {
        description:
          'Each update includes visibility; private content must not be exposed by public projections.',
      },
    },
    {
      name: 'tiers',
      type: 'json',
      defaultValue: [],
      admin: {
        description: 'Reward tiers link existing Products and entitlement/fulfillment references.',
      },
    },
    {
      name: 'progress',
      type: 'json',
      defaultValue: { raisedMinor: '0', supporterCount: 0, history: [] },
    },
    { name: 'calendarEntry', type: 'relationship', relationTo: 'calendar-entries' },
    {
      name: 'supporterVisibility',
      type: 'select',
      defaultValue: 'aggregate',
      options: ['aggregate', 'named-opt-in', 'private'],
    },
    { name: 'newsletterHook', type: 'json' },
    { name: 'productLinks', type: 'json' },
    { name: 'graphics', type: 'relationship', relationTo: 'graphic-documents', hasMany: true },
  ],
}
export const SocialCalendarEntries: CollectionConfig = {
  ...base('calendar-entry-audits', 'action'),
  access: {
    create: () => false,
    update: () => false,
    delete: () => false,
    read: async ({ req }) => {
      const allowed = await operatorSiteReadAccess({ req })
      return allowed === true ? true : allowed ? { actor: { equals: req.user!.id } } : false
    },
  },
  hooks: {
    beforeValidate: [
      ({ data, originalDoc }) => {
        const record = { ...originalDoc, ...data }
        if (!record.calendarEntry && !record.article)
          throw new ValidationError({
            collection: 'calendar-entry-audits',
            errors: [
              {
                path: 'article',
                message: 'A calendar entry or canonical article source is required.',
              },
            ],
          })
        return data
      },
    ],
  },
  fields: [
    {
      name: 'calendarEntry',
      type: 'relationship',
      relationTo: 'calendar-entries',
      required: false,
      index: true,
    },
    { name: 'article', type: 'relationship', relationTo: 'article-family-content', index: true },
    { name: 'action', type: 'text', required: true },
    { name: 'actor', type: 'relationship', relationTo: 'users' },
    { name: 'before', type: 'json' },
    { name: 'after', type: 'json' },
    { name: 'createdAt', type: 'date', required: true },
  ],
}

/**
 * SOI-13A.4 — the bounded manual work surface on the SOI-01 contract
 * (§4 conversation/item, collapsed into one operator record until the
 * SOI-02 inbound runtime ships the full projection). A work item
 * holds a LINK, local notes and provenance — never fetched remote
 * content — and is permanently distinguishable from a
 * provider-synchronized conversation in the same UI.
 */
export const SocialWorkItems: CollectionConfig = {
  ...base('social-work-items', 'sourceUrl'),
  fields: [
    ...ownerFields(),
    {
      name: 'account',
      type: 'relationship',
      relationTo: 'social-accounts' as never,
      index: true,
      admin: {
        description: 'The intended account for this item, when the operator named one.',
      },
    },
    {
      name: 'campaign',
      type: 'relationship',
      relationTo: 'campaigns' as never,
      index: true,
      admin: {
        description:
          'Explicit operator-selected campaign link only — never an inferred match (SOI-13A.4).',
      },
    },
    {
      name: 'kind',
      type: 'select',
      required: true,
      defaultValue: 'captured-post',
      options: ['captured-post', 'reply-task'],
    },
    { name: 'network', type: 'select', required: true, defaultValue: 'x', options: networks },
    {
      name: 'sourceUrl',
      type: 'text',
      required: true,
      admin: {
        description: 'Canonical provider post URL, normalized at capture. Never fetched.',
      },
    },
    {
      name: 'remoteId',
      type: 'text',
      index: true,
      admin: { description: 'Provider post ID as a decimal string, parsed from the URL.' },
    },
    { name: 'intendedHandle', type: 'text' },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'new',
      options: ['new', 'assigned', 'open', 'pending', 'snoozed', 'resolved'],
    },
    { name: 'assignee', type: 'relationship', relationTo: 'users', index: true },
    {
      name: 'priority',
      type: 'select',
      required: true,
      defaultValue: 'normal',
      options: ['low', 'normal', 'high'],
    },
    { name: 'snoozedUntil', type: 'date' },
    {
      name: 'operatorNote',
      type: 'textarea',
      admin: { description: 'Local operator note. Local content, never provider data.' },
    },
    {
      name: 'replyDraft',
      type: 'textarea',
      admin: {
        description:
          'A locally drafted reply. It is sent only by the operator, in the provider’s own surface, and its completion is operator-reported.',
      },
    },
    {
      name: 'dedupeKey',
      type: 'text',
      required: true,
      unique: true,
      admin: {
        description:
          'site + intended account + provider post ID + kind. Deliberate separate tasks use a distinct suffix chosen by the operator.',
      },
    },
    {
      name: 'provenance',
      type: 'select',
      required: true,
      defaultValue: 'manual-capture',
      options: ['manual-capture'],
    },
    {
      name: 'evidenceLevel',
      type: 'select',
      required: true,
      defaultValue: 'operator-reported',
      options: ['operator-reported'],
      admin: {
        description:
          'Manually captured work is operator-reported by construction — never provider-verified.',
      },
    },
    { name: 'capturedBy', type: 'relationship', relationTo: 'users' },
    { name: 'resolvedAt', type: 'date' },
  ],
}

/**
 * SOI-13A.5 — saved listening queries. A saved query is a launcher:
 * the operator opens the provider's own search on demand. Renegade
 * stores the definition, cadence and notes; it never fetches, counts
 * or refreshes results, and shows no live-listening claim.
 */
export const SocialSavedQueries: CollectionConfig = {
  ...base('social-saved-queries', 'label'),
  fields: [
    ...ownerFields(),
    {
      name: 'account',
      type: 'relationship',
      relationTo: 'social-accounts' as never,
      index: true,
    },
    { name: 'label', type: 'text', required: true },
    { name: 'network', type: 'select', required: true, defaultValue: 'x', options: networks },
    {
      name: 'kind',
      type: 'select',
      required: true,
      defaultValue: 'brand-phrase',
      options: ['mentions', 'account-replies', 'brand-phrase', 'topic', 'list', 'profile'],
    },
    { name: 'query', type: 'text', required: true },
    {
      name: 'cadence',
      type: 'text',
      admin: { description: 'Operator review cadence in words (e.g. "weekday mornings").' },
    },
    { name: 'operatorNotes', type: 'textarea' },
    { name: 'lastOpenedAt', type: 'date' },
  ],
}

/**
 * SOI-13A.6 / SOI-01 CONTRACTS §9 (minimal ledger) — per-account
 * external-API spend for direct-api actions. Written only by the
 * routing/workbench services; uncertain outcomes are recorded
 * `unknown` and charged at the estimate until reconciled — a retry
 * may never double-spend an intent key.
 */
export const SocialApiSpend: CollectionConfig = {
  slug: 'social-api-spend',
  admin: { useAsTitle: 'intentKey', group: 'Social Studio' },
  access: {
    create: () => false,
    update: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
  },
  fields: [
    ...ownerFields(),
    {
      name: 'account',
      type: 'relationship',
      relationTo: 'social-accounts' as never,
      required: true,
      index: true,
    },
    { name: 'network', type: 'select', required: true, defaultValue: 'x', options: networks },
    {
      name: 'actionCategory',
      type: 'select',
      required: true,
      // 'template-message' / 'service-reply' arrive with the
      // WhatsApp slice: per-message charges recorded against the
      // same §9 ledger, under the account's transportBudget cap.
      options: [
        'post',
        'link-post',
        'read',
        'search',
        'template-message',
        'service-reply',
        'other',
      ],
    },
    {
      name: 'transport',
      type: 'select',
      required: true,
      defaultValue: 'direct-api',
      options: ['direct-api'],
    },
    { name: 'intentKey', type: 'text', required: true, unique: true },
    { name: 'estimatedUsd', type: 'number', required: true },
    { name: 'actualUsd', type: 'number' },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'reserved',
      options: ['reserved', 'settled', 'unknown', 'waived'],
    },
    {
      name: 'pricingAsOf',
      type: 'text',
      admin: { description: 'Date of the pricing record the estimate was sourced from.' },
    },
    { name: 'note', type: 'text' },
  ],
}

/**
 * ACQ-01C — first-party tracked links (charter §6.3).
 *
 * A tracked link is a stable, opaque, site-scoped key that resolves
 * SERVER-SIDE to a same-site target path stored on this row. The key
 * carries no personal information and no secret; the target can
 * never be supplied by the caller at resolution time, and external
 * destinations are refused at creation (the acquisition link service
 * disallows external redirect destinations — curated external links
 * live on hub tiles and use the normal safe-link handling there).
 * Revocation and retirement are per-link and immediate: a revoked or
 * retired key resolves to a safe same-site explanation (410), never
 * to private content or an unrelated page. `visitCount` counts only
 * countable human visits as classified by the tracked-link service
 * (GET, no prefetch/prerender purpose, no known-bot user agent);
 * HEAD and crawler traffic never move it, and no identifier of any
 * visitor is ever stored on the row.
 */
export const AcquisitionLinks: CollectionConfig = {
  ...base('acquisition-links', 'key'),
  indexes: [{ fields: ['site', 'key'], unique: true }],
  fields: [
    ...ownerFields(),
    {
      name: 'key',
      type: 'text',
      required: true,
      index: true,
      admin: {
        description:
          'Opaque tracked-link key (trk_…), unique per site. Generated by the tracked-link service; carries no personal information.',
      },
    },
    {
      name: 'campaign',
      type: 'relationship',
      relationTo: 'campaigns' as never,
      index: true,
      admin: {
        description:
          'The acquisition campaign this link belongs to, when it belongs to one. The campaign supplies the utm_campaign value at resolution.',
      },
    },
    {
      name: 'targetPath',
      type: 'text',
      required: true,
      admin: {
        description:
          'The same-site destination path (e.g. /articles/welcome). Validated as a safe same-site path at creation; external URLs, protocol-relative paths, encoded traversal and query/fragment parts are refused.',
      },
    },
    {
      name: 'channel',
      type: 'text',
      admin: {
        description:
          'Where this link is placed, in the operator’s words (e.g. instagram-bio, qr-print, podcast-notes). Becomes the utm_source at resolution; QR links use the reserved channel label `qr`.',
      },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'active',
      options: ['active', 'revoked', 'retired'],
      admin: {
        description:
          'Revoked = killed by the operator (abuse, mistake). Retired = wound down in the ordinary course. Both stop resolving immediately.',
      },
    },
    {
      name: 'expiresAt',
      type: 'date',
      admin: {
        description: 'Optional hard expiry. An expired link stops resolving even while active.',
      },
    },
    {
      name: 'visitCount',
      type: 'number',
      defaultValue: 0,
      admin: {
        readOnly: true,
        description:
          'Countable human visits only (see the collection note). Aggregate count; no visitor identifier is stored.',
      },
    },
    { name: 'lastVisitAt', type: 'date', admin: { readOnly: true } },
  ],
}

/**
 * ACQ-01C — the branded link-in-bio hub (charter §6.1).
 *
 * One hub per site path (default `/links`), served on the CUSTOMER’S
 * OWN domain by the public `/links` route — never a Renegade-hosted
 * link page, and no forced Renegade branding anywhere on it. The hub
 * is data, not a page-layout snapshot: its tiles are first-class rows
 * (`link-hub-tiles`) with their own schedule/expiry windows and
 * campaign mappings, which a static layout cannot express. Draft
 * hubs are never served publicly; operators preview through the
 * admin. Tiles render inside the site’s own public chrome and theme.
 */
export const LinkHubs: CollectionConfig = {
  ...base('link-hubs', 'title'),
  indexes: [{ fields: ['site', 'path'], unique: true }],
  fields: [
    ...ownerFields(),
    { name: 'title', type: 'text', required: true },
    {
      name: 'path',
      type: 'text',
      required: true,
      defaultValue: '/links',
      admin: {
        description:
          'The same-site path the hub is served at. The public route serves `/links`; additional paths are data for future routing, not a promise.',
      },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'draft',
      options: ['draft', 'published'],
    },
    {
      name: 'visibility',
      type: 'select',
      required: true,
      defaultValue: 'public',
      options: ['public', 'private'],
    },
    {
      name: 'headerText',
      type: 'textarea',
      admin: { description: 'Short brand line under the hub title, in the operator’s words.' },
    },
    {
      name: 'primaryLabel',
      type: 'text',
      admin: {
        description: 'The pinned primary call to action’s label (e.g. Join the community).',
      },
    },
    {
      name: 'primaryTargetPath',
      type: 'text',
      admin: {
        description:
          'The pinned primary call to action’s same-site target path. Validated as a safe same-site path when the hub is loaded for serving.',
      },
    },
    { name: 'locale', type: 'text' },
    {
      name: 'seoNoIndex',
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description:
          'Ask crawlers not to index this hub. The hub’s canonical URL is always its own untagged path either way.',
      },
    },
  ],
}

/**
 * ACQ-01C — one tile on a link hub (charter §6.1/§6.4).
 *
 * A tile maps to a SPECIFIC source or landing page, not only the
 * generic homepage, and may name the campaign it belongs to — for
 * bio-only attribution the hub honestly identifies the tile/channel,
 * never an exact original impression it cannot know. Internal tiles
 * carry a validated same-site path; external tiles are curated
 * outbound links rendered as ordinary links with safe-link handling
 * (they never pass through the tracked redirect service). Tiles
 * outside their schedule window, or whose internal target stops
 * being a safe path, are not rendered.
 */
export const LinkHubTiles: CollectionConfig = {
  ...base('link-hub-tiles', 'label'),
  fields: [
    ...ownerFields(),
    {
      name: 'hub',
      type: 'relationship',
      relationTo: 'link-hubs' as never,
      required: true,
      index: true,
    },
    { name: 'label', type: 'text', required: true },
    {
      name: 'kind',
      type: 'select',
      required: true,
      defaultValue: 'page',
      options: ['page', 'source', 'external', 'cta'],
      admin: {
        description:
          'page/source/cta tiles link inside this site; external tiles are curated outbound links rendered as plain safe links.',
      },
    },
    {
      name: 'targetPath',
      type: 'text',
      admin: {
        description: 'Same-site target for page/source/cta tiles. Validated before rendering.',
      },
    },
    {
      name: 'externalUrl',
      type: 'text',
      admin: {
        description:
          'Outbound URL for external tiles only. Rendered as a plain link with rel="noopener noreferrer"; never redirected or tracked by the link service.',
      },
    },
    {
      name: 'campaign',
      type: 'relationship',
      relationTo: 'campaigns' as never,
      index: true,
      admin: {
        description:
          'The campaign this tile belongs to, when it belongs to one (charter §6.4 mapping).',
      },
    },
    {
      name: 'pinned',
      type: 'checkbox',
      defaultValue: false,
      admin: { description: 'Pinned tiles render first, in their sort order among themselves.' },
    },
    {
      name: 'sortOrder',
      type: 'number',
      defaultValue: 0,
      admin: { description: 'Order within the hub (and within the pinned group when pinned).' },
    },
    { name: 'startsAt', type: 'date' },
    { name: 'expiresAt', type: 'date' },
  ],
}

/**
 * SOI-02 — durable inbound runtime (SOI-01 CONTRACTS §§2–6).
 *
 * The six collections below are the storage half of the inbound
 * runtime: the verified envelope, the external participant, the
 * projected conversation + item, the outbound action intent, and the
 * per-account sync checkpoint. All are system-written: operators
 * read them through the operator-grant access pattern, but rows are
 * created only by the inbound services (webhook receiver, polling
 * engine, projection job) running with overrideAccess — the same
 * posture as social-queue-items. Site is never caller-selected: every
 * row's site comes from ownerFields via the verified account binding
 * the service resolved server-side.
 *
 * Retention is a field of the record, not an afterthought: every row
 * carries a retentionCategory, envelopes carry an expiry, and the
 * retention job (social-inbound-retention) enforces both.
 */
const inboundRetentionCategories = ['interaction', 'envelope', 'operational'] as const

export const SocialInboundEvents: CollectionConfig = {
  ...base('social-inbound-events', 'providerEventKey'),
  access: {
    ...operatorRelatedSiteAccess('account.site', 'social-accounts'),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  indexes: [{ fields: ['account', 'providerEventKey'], unique: true }],
  fields: [
    ...ownerFields(),
    {
      name: 'account',
      type: 'relationship',
      relationTo: 'social-accounts' as never,
      required: true,
      index: true,
    },
    {
      name: 'transport',
      type: 'select',
      required: true,
      options: ['webhook', 'poll'],
      admin: {
        description:
          'How this event arrived. Webhook envelopes are signature-verified before persistence; poll envelopes are written by the bounded polling engine from an authenticated provider session.',
      },
    },
    {
      name: 'providerEventKey',
      type: 'text',
      required: true,
      index: true,
      admin: {
        description:
          'Provider event identity, or a stable normalized hash of the event unit when the provider supplies none. Unique per account: a replayed callback or poll page hits this key and is acknowledged without a second write.',
      },
    },
    { name: 'eventType', type: 'text', required: true },
    { name: 'stream', type: 'text', index: true },
    { name: 'remoteObjectId', type: 'text', index: true },
    {
      name: 'verification',
      type: 'json',
      admin: {
        description:
          'Verification provenance: method (provider signature scheme or poll session), when it verified, and the non-secret key identifier. Never the secret itself.',
      },
    },
    {
      name: 'payload',
      type: 'json',
      admin: {
        description:
          'Minimal event payload/reference, bounded at ingest. Raw bodies are not retained indefinitely: the envelope expires per its retention category and the projected records (§§3–4) are the durable content.',
      },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'received',
      options: ['received', 'projected', 'quarantined', 'failed', 'expired'],
    },
    { name: 'attempts', type: 'number', defaultValue: 0 },
    { name: 'lastError', type: 'json' },
    { name: 'remoteAt', type: 'date' },
    { name: 'expiresAt', type: 'date', index: true },
    {
      name: 'retentionCategory',
      type: 'select',
      required: true,
      defaultValue: 'envelope',
      options: [...inboundRetentionCategories],
    },
  ],
}

export const SocialExternalParticipants: CollectionConfig = {
  ...base('social-external-participants', 'displayName'),
  access: {
    ...operatorRelatedSiteAccess('account.site', 'social-accounts'),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  indexes: [{ fields: ['account', 'providerActorId'], unique: true }],
  fields: [
    ...ownerFields(),
    {
      name: 'account',
      type: 'relationship',
      relationTo: 'social-accounts' as never,
      required: true,
      index: true,
    },
    {
      name: 'providerActorId',
      type: 'text',
      required: true,
      index: true,
      admin: {
        description:
          'Opaque provider-scoped actor ID, namespaced by the owning account. Never an email address and never matched against members automatically (CONTRACTS §3).',
      },
    },
    { name: 'displayName', type: 'text' },
    { name: 'handle', type: 'text' },
    {
      name: 'profileUrl',
      type: 'text',
      admin: {
        description:
          'Source link for the actor on the provider, only when the provider payload grounded it.',
      },
    },
    {
      name: 'linkedMember',
      type: 'relationship',
      relationTo: 'members',
      index: true,
      admin: {
        description:
          'Explicit, consented link to a first-party member, created only through the identity services with provenance. Absent for almost every participant; a participant can never authenticate as this member.',
      },
    },
    { name: 'linkProvenance', type: 'json' },
    {
      name: 'retentionCategory',
      type: 'select',
      required: true,
      defaultValue: 'interaction',
      options: [...inboundRetentionCategories],
    },
  ],
}

export const SocialConversations: CollectionConfig = {
  ...base('social-conversations', 'canonicalKey'),
  access: {
    ...operatorRelatedSiteAccess('account.site', 'social-accounts'),
    create: () => false,
    delete: () => false,
  },
  fields: [
    ...ownerFields(),
    {
      name: 'account',
      type: 'relationship',
      relationTo: 'social-accounts' as never,
      required: true,
      index: true,
    },
    {
      name: 'canonicalKey',
      type: 'text',
      required: true,
      unique: true,
      admin: {
        description:
          'account + channel + thread identity, computed by the projection. The canonical-object dedupe layer (CONTRACTS §2): replays and overlapping poll pages converge on this key.',
      },
    },
    {
      name: 'channelType',
      type: 'select',
      required: true,
      options: ['public-comment', 'mention', 'direct', 'review', 'other'],
    },
    { name: 'threadRemoteId', type: 'text', required: true, index: true },
    { name: 'rootRemoteId', type: 'text', index: true },
    {
      name: 'externalPost',
      type: 'relationship',
      relationTo: 'external-posts' as never,
      index: true,
      admin: {
        description:
          'The native publication this thread hangs off, when the root object is one of ours. Nullable: mentions and reviews may have no publication. (Named externalPost: `publication` is the ownerFields outlet relation.)',
      },
    },
    { name: 'remoteUrl', type: 'text' },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'new',
      options: ['new', 'assigned', 'open', 'pending', 'snoozed', 'resolved'],
    },
    { name: 'assignee', type: 'relationship', relationTo: 'users', index: true },
    { name: 'team', type: 'text' },
    {
      name: 'priority',
      type: 'select',
      required: true,
      defaultValue: 'normal',
      options: ['low', 'normal', 'high'],
    },
    {
      name: 'version',
      type: 'number',
      defaultValue: 1,
      admin: {
        description:
          'Optimistic version for assignment/resolve compare-and-set (SOI-05). Projection bumps it when the thread changes materially.',
      },
    },
    { name: 'lastInboundAt', type: 'date' },
    { name: 'lastOutboundAt', type: 'date' },
    {
      name: 'policyExpiresAt',
      type: 'date',
      admin: {
        description:
          'Provider reply-window expiry for this thread, when the provider declares one. Sends re-evaluate against it at dispatch time.',
      },
    },
    { name: 'tags', type: 'json', defaultValue: [] },
    {
      name: 'snoozedUntil',
      type: 'date',
      admin: {
        description:
          'SOI-05: when a snoozed conversation resurfaces. A new inbound item reopens a snoozed conversation immediately (the counterparty acted; the message wins over the snooze) and an expired snooze reads as open in the inbox.',
      },
    },
    { name: 'resolutionReason', type: 'text' },
    {
      name: 'retentionCategory',
      type: 'select',
      required: true,
      defaultValue: 'interaction',
      options: [...inboundRetentionCategories],
    },
  ],
}

export const SocialInteractionItems: CollectionConfig = {
  ...base('social-interaction-items', 'canonicalKey'),
  access: {
    ...operatorRelatedSiteAccess('account.site', 'social-accounts'),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    ...ownerFields(),
    {
      name: 'account',
      type: 'relationship',
      relationTo: 'social-accounts' as never,
      required: true,
      index: true,
    },
    {
      name: 'conversation',
      type: 'relationship',
      relationTo: 'social-conversations' as never,
      required: true,
      index: true,
    },
    {
      name: 'canonicalKey',
      type: 'text',
      required: true,
      unique: true,
      admin: {
        description:
          'account + remote object ID, computed by the projection. One canonical row per remote item; edits raise its version, deletes tombstone it.',
      },
    },
    {
      name: 'direction',
      type: 'select',
      required: true,
      options: ['inbound', 'outbound', 'note'],
      admin: {
        description:
          'inbound/outbound are provider source-of-truth content. `note` is reserved for staff-only local notes (SOI-05) and is distinguished at the type level, never rendered as provider content.',
      },
    },
    {
      name: 'participant',
      type: 'relationship',
      relationTo: 'social-external-participants' as never,
      index: true,
    },
    { name: 'remoteId', type: 'text', required: true, index: true },
    { name: 'parentRemoteId', type: 'text', index: true },
    {
      name: 'body',
      type: 'textarea',
      admin: {
        description:
          'Sanitized plain text only: markup is stripped at ingest, remote content is never rendered as script or fetched for tracking media (THREAT-MODEL).',
      },
    },
    {
      name: 'attachments',
      type: 'json',
      defaultValue: [],
      admin: {
        description:
          'Attachment references only (kind, grounded remote URL, ingested media asset, size, MIME). Bytes arrive exclusively through the safe media pipeline, bounded.',
      },
    },
    {
      name: 'visibility',
      type: 'select',
      required: true,
      defaultValue: 'public',
      options: ['public', 'private'],
      admin: {
        description:
          'Private items live only in the authorized inbox scope: never in public content, listening streams, analytics bodies or exports (CONTRACTS §4).',
      },
    },
    {
      name: 'moderationState',
      type: 'select',
      required: true,
      defaultValue: 'clear',
      options: ['clear', 'review', 'restricted', 'removed'],
    },
    {
      name: 'deleted',
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description:
          'Tombstone: the provider deleted (or a delete arrived before the create). A tombstoned row blocks resurrection by older creates; the projection keeps the row so version checks stay meaningful.',
      },
    },
    { name: 'tombstone', type: 'json' },
    { name: 'version', type: 'number', defaultValue: 1 },
    { name: 'remoteAt', type: 'date', required: true },
    {
      name: 'receipt',
      type: 'json',
      admin: {
        description: 'Provider receipt/status for outbound items, when the provider returned one.',
      },
    },
    {
      name: 'retentionCategory',
      type: 'select',
      required: true,
      defaultValue: 'interaction',
      options: [...inboundRetentionCategories],
    },
  ],
}

export const SocialActionIntents: CollectionConfig = {
  ...base('social-action-intents', 'actionKey'),
  access: {
    ...operatorRelatedSiteAccess('account.site', 'social-accounts'),
    delete: () => false,
  },
  fields: [
    ...ownerFields(),
    {
      name: 'account',
      type: 'relationship',
      relationTo: 'social-accounts' as never,
      required: true,
      index: true,
    },
    {
      name: 'conversation',
      type: 'relationship',
      relationTo: 'social-conversations' as never,
      required: true,
      index: true,
    },
    {
      name: 'actionKey',
      type: 'text',
      required: true,
      unique: true,
      admin: {
        description:
          'Immutable idempotency key for this action. A retry never mints a second key, so a retry can never double-send (CONTRACTS §5).',
      },
    },
    {
      name: 'operation',
      type: 'select',
      required: true,
      options: [
        'reply-public',
        'reply-private',
        'direct-message',
        'moderate-hide',
        'moderate-delete',
        'react',
        // WhatsApp slice: an approved-template send — the only
        // provider-sanctioned initiation outside the 24-hour
        // service window. Executed only by the WhatsApp adapter,
        // only with a recorded opt-in and the §9 spend preflight.
        'template-message',
      ],
    },
    {
      name: 'contentHash',
      type: 'text',
      required: true,
      admin: {
        description: 'Hash of the approved content + target. Approval binds to this hash.',
      },
    },
    { name: 'content', type: 'json' },
    {
      name: 'actor',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
      admin: { description: 'The authorized staff actor who approved this action.' },
    },
    {
      name: 'conversationVersion',
      type: 'number',
      required: true,
      admin: {
        description:
          'Conversation version the approval was taken against (compare-and-set). A changed conversation invalidates the send until re-approved.',
      },
    },
    {
      name: 'state',
      type: 'select',
      required: true,
      defaultValue: 'draft',
      options: [
        'draft',
        'approved',
        'queued',
        'sending',
        'confirmed',
        'failed',
        'unknown',
        'manual-handoff',
        'canceled',
      ],
    },
    {
      name: 'preflight',
      type: 'json',
      admin: {
        description:
          'Policy + quota preflight result recorded at approval and re-evaluated at send time.',
      },
    },
    { name: 'attempts', type: 'json', defaultValue: [] },
    {
      name: 'receipt',
      type: 'json',
      admin: {
        description:
          'Verified provider receipt, or the unknown-outcome record. `unknown` quarantines until reconciliation or a reviewed disposition — never a blind retry.',
      },
    },
    {
      name: 'completionKind',
      type: 'select',
      options: ['provider-confirmed', 'operator-reported'],
      admin: {
        description:
          'Manual completion is operator-reported, permanently distinguishable from provider-confirmed (the CSI-03 precedent).',
      },
    },
    {
      name: 'retentionCategory',
      type: 'select',
      required: true,
      defaultValue: 'operational',
      options: [...inboundRetentionCategories],
    },
  ],
}

export const SocialSyncCheckpoints: CollectionConfig = {
  ...base('social-sync-checkpoints', 'stream'),
  access: {
    ...operatorRelatedSiteAccess('account.site', 'social-accounts'),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  indexes: [{ fields: ['account', 'stream'], unique: true }],
  fields: [
    ...ownerFields(),
    {
      name: 'account',
      type: 'relationship',
      relationTo: 'social-accounts' as never,
      required: true,
      index: true,
    },
    {
      name: 'stream',
      type: 'text',
      required: true,
      admin: {
        description: 'Stream key within the account (e.g. comments, mentions, notifications).',
      },
    },
    { name: 'cursor', type: 'text' },
    { name: 'watermarkAt', type: 'date' },
    {
      name: 'overlapSeconds',
      type: 'number',
      defaultValue: 300,
      admin: {
        description:
          'Polling overlap window: pages re-read this far behind the watermark so late-arriving items are seen; dedupe makes the replay safe.',
      },
    },
    { name: 'leaseOwner', type: 'text' },
    { name: 'leaseUntil', type: 'date' },
    { name: 'nextRunAt', type: 'date', index: true },
    {
      name: 'quotaState',
      type: 'json',
      defaultValue: {},
      admin: {
        description:
          'Per-day poll counters and cap state. A capped stream backs off to the next day instead of retry-storming the provider.',
      },
    },
    { name: 'backlog', type: 'number', defaultValue: 0 },
    { name: 'lastError', type: 'json' },
    { name: 'lastSuccessAt', type: 'date' },
    {
      name: 'lastCompleteCoverageAt',
      type: 'date',
      admin: {
        description:
          'Last time a poll completed a full pass over the stream. Stale or incomplete coverage is visible here, never silently presented as current.',
      },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'idle',
      options: ['idle', 'running', 'backoff', 'stalled', 'disabled', 'revoked'],
    },
    {
      name: 'retentionCategory',
      type: 'select',
      required: true,
      defaultValue: 'operational',
      options: [...inboundRetentionCategories],
    },
  ],
}

export const SocialInboxReadStates: CollectionConfig = {
  ...base('social-inbox-read-states', 'id'),
  access: {
    read: operatorSiteReadAccess,
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  indexes: [{ fields: ['user', 'conversation'], unique: true }],
  fields: [
    ...ownerFields(),
    {
      name: 'user',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
      admin: {
        description:
          'The staff user this read state belongs to. Unread is per staff (SOI-05, gate A18): one operator reading a thread never clears another operator\u2019s unread.',
      },
    },
    {
      name: 'conversation',
      type: 'relationship',
      relationTo: 'social-conversations' as never,
      required: true,
      index: true,
    },
    {
      name: 'readThroughAt',
      type: 'date',
      admin: {
        description:
          'Inbound items with remoteAt at or before this instant are read for this user. Null means nothing read yet.',
      },
    },
    {
      name: 'markedUnread',
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description:
          'Explicit mark-unread: wins over readThroughAt until the user reads again or a newer inbound item arrives.',
      },
    },
  ],
}

export const SocialSavedReplies: CollectionConfig = {
  ...base('social-saved-replies', 'title'),
  fields: [
    ...ownerFields(),
    {
      name: 'kind',
      type: 'select',
      required: true,
      defaultValue: 'reply',
      options: ['reply', 'signature'],
      admin: {
        description:
          'SOI-05 saved replies and per-staff signatures. AI drafts are NOT stored here \u2014 response generation arrives after SOI-08 by charter sequencing.',
      },
    },
    { name: 'title', type: 'text', required: true },
    { name: 'body', type: 'textarea', required: true },
    {
      name: 'account',
      type: 'relationship',
      relationTo: 'social-accounts' as never,
      index: true,
      admin: {
        description: 'Optional account scope. Empty means the macro is offered for every account.',
      },
    },
    {
      name: 'createdBy',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
    },
  ],
}

export const SocialInboxViews: CollectionConfig = {
  ...base('social-inbox-views', 'name'),
  fields: [
    ...ownerFields(),
    { name: 'name', type: 'text', required: true },
    {
      name: 'filters',
      type: 'json',
      required: true,
      admin: {
        description:
          'Saved inbox filter set (status / account / network / channel / assignee / priority / tag / unread / age). Filters only \u2014 a view can never widen the operator\u2019s grant scope; the inbox service re-applies site scoping on every read.',
      },
    },
    {
      name: 'createdBy',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
      admin: {
        description:
          'The staff user who owns this view. (Named createdBy: `owner` is the member-scope field from ownerFields.)',
      },
    },
    {
      name: 'shared',
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description:
          'Shared views are visible to other operators on the same site; private views only to their owner.',
      },
    },
  ],
}

export const SocialInboxSettings: CollectionConfig = {
  ...base('social-inbox-settings', 'id'),
  indexes: [{ fields: ['site'], unique: true }],
  fields: [
    ...ownerFields(),
    {
      name: 'teamFeaturesEnabled',
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description:
          'SOI-05 pre-clear (adopted 2026-12-18): team furniture \u2014 SLA timers, business hours, routing, escalation \u2014 is built whole but hidden until an install turns it on. Solo creators never see it. Default off.',
      },
    },
    {
      name: 'businessHours',
      type: 'json',
      admin: {
        description:
          'Weekly business-hours schedule: { timezone, days: { "0".."6": [{ start: "HH:MM", end: "HH:MM" }] }, holidays: ["YYYY-MM-DD"] }. Evaluated by the pure SLA module with DST-correct local-time math.',
      },
    },
    {
      name: 'slaPolicy',
      type: 'json',
      admin: {
        description:
          'Per-priority budgets in business minutes: { firstResponse: { low, normal, high }, resolution: { low, normal, high } }.',
      },
    },
    {
      name: 'routing',
      type: 'json',
      admin: {
        description:
          'Assignment routing rules: { mode: "manual" | "round-robin", skills: [{ tag, userIds }] , capacityPerUser }. Applied only when team features are enabled; manual assignment always remains available.',
      },
    },
    {
      name: 'escalation',
      type: 'json',
      admin: {
        description:
          'Escalation rules: { breachAction: "flag" | "reassign", reassignTo }. Surfaced in the inbox only when team features are enabled.',
      },
    },
    {
      name: 'aiAssist',
      type: 'json',
      admin: {
        description:
          'SOI-08 AI-assist configuration: { privateContentExternal: boolean }. OWNER-APPROVALS Q6 as adopted 2026-12-23: private (direct) conversation content is sent to an external model provider ONLY when the owner explicitly sets privateContentExternal true here. Absent or false, private conversations use the deterministic local path and no private body leaves the install.',
      },
    },
  ],
}

export const SocialInboxAudit: CollectionConfig = {
  ...base('social-inbox-audit', 'action'),
  access: {
    read: operatorSiteReadAccess,
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    ...ownerFields(),
    {
      name: 'conversation',
      type: 'relationship',
      relationTo: 'social-conversations' as never,
      index: true,
    },
    {
      name: 'actor',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
    },
    {
      name: 'action',
      type: 'text',
      required: true,
      index: true,
      admin: {
        description:
          'Staff action audit (SOI-05 deliverable): assign / unassign / status / snooze / note / tag / priority / read / bulk / export / link / settings. Append-only; written by the inbox service behind its gates, never by clients directly.',
      },
    },
    { name: 'detail', type: 'json' },
  ],
}

/**
 * SOI-08 — AI-assist suggestions for the operations inbox
 * (charter §7 SOI-08; gate A27; adopted 2026-12-23). A
 * suggestion is a proposal a human accepts or dismisses: a
 * reply draft (kind `reply-draft`, text in `body`) or a triage
 * assessment (kind `triage`, bounded JSON in `suggestion`).
 * Accepting never sends and never mutates the conversation —
 * the draft loads into the composer and outbound stays on the
 * SOI-03 action-intent family; triage is applied, if at all,
 * through the existing compare-and-set queue actions. Rows are
 * written only by the inbox AI service (gateway path or the
 * deterministic local fallback, distinguished by `source`) —
 * never by clients directly. Private conversation content is
 * not copied into previews or search anywhere; a suggestion
 * body lives only on this record and in the thread view.
 */
export const SocialInboxAiSuggestions: CollectionConfig = {
  slug: 'social-inbox-ai-suggestions',
  admin: { useAsTitle: 'kind', group: 'Social Studio' },
  access: {
    read: operatorSiteReadAccess,
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    ...ownerFields(),
    {
      name: 'conversation',
      type: 'relationship',
      relationTo: 'social-conversations' as never,
      required: true,
      index: true,
    },
    {
      name: 'kind',
      type: 'select',
      required: true,
      options: ['reply-draft', 'triage'],
      admin: {
        description:
          'reply-draft: a proposed reply text (see body). triage: a proposed priority / tags / sentiment assessment (see suggestion).',
      },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'pending',
      options: ['pending', 'accepted', 'dismissed'],
      admin: {
        description:
          'A suggestion is pending until a human decides. Accepting a draft loads it into the composer (sending stays on the action-intent family); accepting triage records the decision only — queue changes stay on the compare-and-set actions.',
      },
    },
    {
      name: 'body',
      type: 'textarea',
      admin: {
        description: 'The proposed reply text for kind reply-draft. Never sent by the AI service.',
      },
    },
    {
      name: 'suggestion',
      type: 'json',
      admin: {
        description:
          'For kind triage: { priority, tags, sentiment, reason } — bounded and validated at the gateway (AI source) or produced by the deterministic rules (local source).',
      },
    },
    {
      name: 'source',
      type: 'select',
      required: true,
      options: ['ai', 'local'],
      admin: {
        description:
          'ai: produced by the owner-configured model provider through the AI gateway. local: produced by the deterministic saved-reply / rules fallback (no provider configured, provider down, or private content not configured for external models).',
      },
    },
    { name: 'providerKey', type: 'text' },
    { name: 'model', type: 'text' },
    {
      name: 'auditId',
      type: 'text',
      required: true,
      index: true,
      admin: {
        description:
          'The gateway audit id for AI-source suggestions (redacted; no prompt or credential material), or a local: id for deterministic suggestions.',
      },
    },
    {
      name: 'usage',
      type: 'json',
      admin: {
        description:
          'Provider usage for AI-source suggestions: { inputTokens, outputTokens, estimatedCostUsd }. Spend itself settles on the ai-connections budget lease, not here.',
      },
    },
    {
      name: 'createdBy',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
    },
    { name: 'decidedBy', type: 'relationship', relationTo: 'users' },
    { name: 'decidedAt', type: 'date' },
  ],
}

/**
 * WhatsApp slice — recorded opt-in state per (account, phone
 * number). Meta requires opt-in before a business messages
 * someone, and so does this install (pre-clear adopted
 * 2026-12-19): a template send refuses anyone without an
 * `opted-in` row, and an `opted-out` / `blocked` row refuses
 * every send immediately. Rows are written only by the WhatsApp
 * service (inbound-message capture, STOP/START keywords,
 * operator-recorded) — never by clients directly. The phone
 * number is PII: it is the participant's provider actor ID, and
 * it is masked in lists and logs by the surfaces that show it.
 */
export const SocialWhatsAppOptIns: CollectionConfig = {
  slug: 'social-whatsapp-opt-ins',
  admin: { useAsTitle: 'phoneNumber', group: 'Social Studio' },
  access: {
    create: () => false,
    update: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
  },
  indexes: [{ fields: ['account', 'phoneNumber'], unique: true }],
  fields: [
    ...ownerFields(),
    {
      name: 'account',
      type: 'relationship',
      relationTo: 'social-accounts' as never,
      required: true,
      index: true,
    },
    {
      name: 'participant',
      type: 'relationship',
      relationTo: 'social-external-participants' as never,
      index: true,
      admin: {
        description:
          'The projected participant for this number on this account, when one exists. The number itself is the join key; the link is provenance only.',
      },
    },
    {
      name: 'phoneNumber',
      type: 'text',
      required: true,
      index: true,
      admin: {
        description:
          'The WhatsApp user id (wa_id, digits only). PII — masked in list surfaces and never written to logs in full.',
      },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'opted-in',
      options: ['opted-in', 'opted-out', 'blocked'],
    },
    {
      name: 'source',
      type: 'select',
      required: true,
      options: ['inbound-message', 'operator-recorded', 'import'],
      admin: {
        description:
          'Where this opt-in state was recorded: the person messaged the business first, an operator recorded it, or it arrived with an imported consent record.',
      },
    },
    { name: 'recordedAt', type: 'date', required: true },
    { name: 'note', type: 'text' },
    {
      name: 'retentionCategory',
      type: 'select',
      required: true,
      defaultValue: 'operational',
      options: [...inboundRetentionCategories],
    },
  ],
}

/**
 * WhatsApp slice — the account's approved message templates,
 * synced from the owner's own WABA (creating and submitting
 * templates stays in Meta's tools, per the adopted pre-clear).
 * Only APPROVED utility/authentication templates are stored:
 * marketing templates are refused at sync (they do not deliver
 * to US numbers and a marketing blast surface contradicts the
 * anti-spam doctrine), and unapproved templates are not sendable
 * state. Rows are written only by the sync service.
 */
export const SocialWhatsAppTemplates: CollectionConfig = {
  slug: 'social-whatsapp-templates',
  admin: { useAsTitle: 'name', group: 'Social Studio' },
  access: {
    create: () => false,
    update: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
  },
  indexes: [{ fields: ['account', 'name', 'language'], unique: true }],
  fields: [
    ...ownerFields(),
    {
      name: 'account',
      type: 'relationship',
      relationTo: 'social-accounts' as never,
      required: true,
      index: true,
    },
    { name: 'name', type: 'text', required: true, index: true },
    { name: 'language', type: 'text', required: true },
    {
      name: 'category',
      type: 'select',
      required: true,
      options: ['utility', 'authentication'],
    },
    {
      name: 'bodyText',
      type: 'textarea',
      admin: {
        description:
          'The approved BODY component text with {{n}} placeholders, as returned by the provider at sync time. Used to render the honest projected copy of a sent template.',
      },
    },
    {
      name: 'parameterCount',
      type: 'number',
      defaultValue: 0,
      admin: {
        description: 'How many positional {{n}} parameters the body text declares.',
      },
    },
    { name: 'syncedAt', type: 'date', required: true },
    {
      name: 'retentionCategory',
      type: 'select',
      required: true,
      defaultValue: 'operational',
      options: [...inboundRetentionCategories],
    },
  ],
}

export const SocialAccountGroups: CollectionConfig = {
  ...base('social-account-groups', 'label'),
  fields: [
    ...ownerFields(),
    { name: 'label', type: 'text', required: true },
    {
      name: 'accounts',
      type: 'relationship',
      relationTo: 'social-accounts' as never,
      hasMany: true,
      admin: {
        description:
          'SOI-06: a named destination set for the composer. Selecting the group in the Command Center selects exactly these accounts; the group stores no credentials and grants nothing by itself.',
      },
    },
  ],
}
export const SocialReviewComments: CollectionConfig = {
  ...base('social-review-comments', 'id'),
  access: operatorRelatedSiteAccess('draft.site', 'social-drafts'),
  fields: [
    ...ownerFields(),
    {
      name: 'draft',
      type: 'relationship',
      relationTo: 'social-drafts' as never,
      required: true,
      index: true,
    },
    {
      name: 'variant',
      type: 'relationship',
      relationTo: 'social-network-variants' as never,
      admin: {
        description: 'Optional: the specific network variant this comment addresses.',
      },
    },
    {
      name: 'author',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
    },
    {
      name: 'body',
      type: 'textarea',
      required: true,
      admin: {
        description:
          'SOI-06: revision comment on a draft under review. Staff-only; never leaves the install and never appears in any provider payload.',
      },
    },
  ],
}

/**
 * SOI-07 — listening streams (charter §7 SOI-07; gates A23–A26;
 * pre-clear adopted 2026-12-22 with Matthew's sharpening: listen
 * to the best of our current ability — every legitimate channel
 * that exists, with the pre-clear's limits kept as honesty rules,
 * never capability limits).
 *
 * A stream is a saved, source-scoped query. Its coverage is always
 * labeled: `lastStatus` distinguishes a valid zero (`no-results`)
 * from a source that could not be read (`unavailable`), a source
 * held by the cost gate (`cost-blocked`) and a failed read
 * (`error`). Nothing in this family ever claims whole-internet
 * coverage.
 */
export const SocialListeningStreams: CollectionConfig = {
  ...base('social-listening-streams', 'label'),
  fields: [
    ...ownerFields(),
    { name: 'label', type: 'text', required: true },
    {
      name: 'account',
      type: 'relationship',
      relationTo: 'social-accounts' as never,
      index: true,
      admin: {
        description:
          'The connected account this stream listens through, when the channel is account-scoped. RSS and licensed-connector streams carry no account.',
      },
    },
    {
      name: 'network',
      type: 'text',
      index: true,
      admin: {
        description:
          'Provider key for account-scoped channels (bluesky, mastodon, x, …), or the channel family itself (rss, licensed). Free text on purpose: listening channels are not limited to the publishing network enum.',
      },
    },
    {
      name: 'kind',
      type: 'select',
      required: true,
      defaultValue: 'owned-mentions',
      options: [
        'owned-mentions',
        'keyword-search',
        'account-search',
        'rss-feed',
        'x-notification-email',
        'competitor-metrics',
        'community-trends',
        'licensed-connector',
      ],
      admin: {
        description:
          'The listening channel. owned-mentions rides the SOI-02 inbound projection; keyword/account search use the provider’s documented search surface only; rss-feed polls a public feed through safeFetch; x-notification-email ingests the owner’s own X notification emails as an UNVERIFIED candidate; competitor-metrics snapshots permitted public account metrics only; community-trends aggregates consented first-party public activity; licensed-connector is a contract only — no vendor is selected or purchased.',
      },
    },
    {
      name: 'query',
      type: 'json',
      defaultValue: {},
      admin: {
        description:
          'Bounded query definition: terms, exclusions, accounts, hashtags, language. Validated by the listening service — no regex, no provider operator syntax beyond quoted phrases and exclusions.',
      },
    },
    {
      name: 'sourceConfig',
      type: 'json',
      defaultValue: {},
      admin: {
        description:
          'Channel configuration: feedUrl (rss), senderAllowlist (x-notification-email), competitor handle (competitor-metrics). Never a credential.',
      },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'active',
      options: ['active', 'paused', 'silenced', 'disabled'],
      admin: {
        description:
          'silenced stops alerts but keeps collecting; paused stops syncing; disabled is terminal until an operator re-enables it.',
      },
    },
    {
      name: 'cadenceMinutes',
      type: 'number',
      defaultValue: 60,
      admin: { description: 'Sync cadence in minutes; the service clamps it to a sane floor.' },
    },
    { name: 'nextSyncAt', type: 'date', index: true },
    { name: 'lastSyncAt', type: 'date' },
    {
      name: 'lastStatus',
      type: 'select',
      required: true,
      defaultValue: 'never',
      options: ['never', 'ok', 'no-results', 'unavailable', 'cost-blocked', 'error'],
      admin: {
        description:
          'Outcome of the last sync. `no-results` is a valid zero; `unavailable` means the source could not be read at all — the two are never conflated (A23).',
      },
    },
    { name: 'lastError', type: 'json' },
    {
      name: 'coverageNote',
      type: 'text',
      admin: {
        description:
          'Honest coverage label for this stream: what it can actually see, its window and its known gaps. Written by the service at stream creation and refreshed at sync.',
      },
    },
    {
      name: 'alertConfig',
      type: 'json',
      defaultValue: {},
      admin: {
        description:
          'Alert discipline: dailyCap, anomalyEnabled, anomalyMinBaselineDays, anomalyMultiplier, tags. Caps and silence are enforced by the service, not the UI (A25).',
      },
    },
    {
      name: 'monthlyCostCapUsd',
      type: 'number',
      admin: {
        description:
          'Optional per-stream monthly cap for metered listening. The account’s transport budget cap also applies; the lower of the two governs. No cap recorded anywhere means no paid listening (A26).',
      },
    },
    {
      name: 'retentionCategory',
      type: 'select',
      required: true,
      defaultValue: 'interaction',
      options: [...inboundRetentionCategories],
    },
  ],
}

/**
 * SOI-07 — listening observations. An observation is something a
 * stream SAW; it is not an inbox conversation and it never becomes
 * an outbound action. It links to an inbox interaction item only
 * when the item is genuinely replyable through an authorized
 * channel (owned mentions already projected by SOI-02). Private
 * content never lands here: public and owned surfaces only.
 * Deduped per stream by provider/source ID or canonical URL;
 * `clusterKey` groups the same item seen by several streams so
 * cross-posts never inflate volume (A24).
 */
export const SocialListeningObservations: CollectionConfig = {
  ...base('social-listening-observations', 'dedupeKey'),
  access: {
    ...operatorRelatedSiteAccess('stream.site', 'social-listening-streams'),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  indexes: [{ fields: ['stream', 'dedupeKey'], unique: true }],
  fields: [
    ...ownerFields(),
    {
      name: 'stream',
      type: 'relationship',
      relationTo: 'social-listening-streams' as never,
      required: true,
      index: true,
    },
    {
      name: 'account',
      type: 'relationship',
      relationTo: 'social-accounts' as never,
      index: true,
    },
    {
      name: 'dedupeKey',
      type: 'text',
      required: true,
      index: true,
      admin: {
        description:
          'Provider/source identity for this item within the stream (provider ID, or a hash of the canonical URL when the source gives no ID). Unique per stream: a re-sync converges on this key instead of writing a second row.',
      },
    },
    {
      name: 'clusterKey',
      type: 'text',
      index: true,
      admin: {
        description:
          'Cross-stream cluster identity (canonical URL / provider object hash). Volume counts dedupe on this key so one cross-posted item is one observation of reach, not five.',
      },
    },
    { name: 'network', type: 'text', index: true },
    { name: 'sourceKind', type: 'text', required: true },
    { name: 'remoteId', type: 'text', index: true },
    { name: 'authorName', type: 'text' },
    { name: 'authorHandle', type: 'text' },
    { name: 'authorUrl', type: 'text' },
    {
      name: 'body',
      type: 'textarea',
      admin: {
        description:
          'Sanitized plain-text excerpt, bounded at ingest. Public content only — private messages are never listening material (CONTRACTS §4).',
      },
    },
    { name: 'sourceUrl', type: 'text' },
    { name: 'remoteAt', type: 'date', required: true, index: true },
    {
      name: 'sentimentLabel',
      type: 'select',
      required: true,
      defaultValue: 'unknown',
      options: ['positive', 'neutral', 'negative', 'unknown'],
      admin: {
        description:
          'Local heuristic sentiment. `unknown` is the honest answer below the confidence floor — a low-confidence score is never dressed up as a reading (pre-clear §6).',
      },
    },
    {
      name: 'sentimentConfidence',
      type: 'number',
      admin: { description: '0..1 heuristic confidence; absent when the label is unknown.' },
    },
    {
      name: 'metrics',
      type: 'json',
      defaultValue: {},
      admin: {
        description:
          'Permitted public metrics for competitor-metrics snapshots (followers, posts, following). Public numbers only — no identity harvesting, no audience inference.',
      },
    },
    {
      name: 'evidenceLevel',
      type: 'select',
      required: true,
      defaultValue: 'provider-verified',
      options: ['provider-verified', 'operator-reported', 'unverified-candidate'],
      admin: {
        description:
          'x-notification-email observations are `unverified-candidate` until a live account proves the route; they are never presented as provider truth.',
      },
    },
    {
      name: 'replyable',
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description:
          'True only when this observation is an owned, authorized-channel item that already lives in the inbox. Listening alone never makes anything replyable.',
      },
    },
    {
      name: 'inboxItem',
      type: 'relationship',
      relationTo: 'social-interaction-items' as never,
      index: true,
      admin: {
        description: 'The inbox interaction item this observation links to, when replyable.',
      },
    },
    {
      name: 'retentionCategory',
      type: 'select',
      required: true,
      defaultValue: 'interaction',
      options: [...inboundRetentionCategories],
    },
  ],
}

/**
 * SOI-07 — listening alerts and digests. Alerts are how listening
 * speaks; the caps live here durably (one row per stream + kind +
 * window via `dedupeKey`) so a chatty stream cannot buzz past its
 * daily cap across restarts, and silence/opt-out is a state, not
 * a hope (A25). Weekly digests are rows of kind `digest` composed
 * by the digest task.
 */
export const SocialListeningAlerts: CollectionConfig = {
  ...base('social-listening-alerts', 'title'),
  access: {
    ...operatorRelatedSiteAccess('stream.site', 'social-listening-streams'),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  indexes: [{ fields: ['dedupeKey'], unique: true }],
  fields: [
    ...ownerFields(),
    {
      name: 'stream',
      type: 'relationship',
      relationTo: 'social-listening-streams' as never,
      required: true,
      index: true,
    },
    {
      name: 'kind',
      type: 'select',
      required: true,
      options: ['volume-anomaly', 'stream-unavailable', 'cost-cap', 'digest'],
    },
    { name: 'title', type: 'text', required: true },
    { name: 'detail', type: 'json', defaultValue: {} },
    {
      name: 'state',
      type: 'select',
      required: true,
      defaultValue: 'pending',
      options: ['pending', 'delivered', 'suppressed', 'silenced'],
      admin: {
        description:
          'suppressed = held by the daily alert cap; silenced = the stream’s alerts are muted by the operator. Both are visible states, never silent drops.',
      },
    },
    { name: 'observationCount', type: 'number', defaultValue: 0 },
    { name: 'windowStart', type: 'date' },
    { name: 'windowEnd', type: 'date' },
    { name: 'deliveredAt', type: 'date' },
    {
      name: 'dedupeKey',
      type: 'text',
      required: true,
      admin: {
        description:
          'stream + kind + window. One alert per window per kind, however often sync runs.',
      },
    },
    {
      name: 'retentionCategory',
      type: 'select',
      required: true,
      defaultValue: 'operational',
      options: [...inboundRetentionCategories],
    },
  ],
}

/**
 * SOI-09 — metric snapshots (charter §7 SOI-09; gates A30–A33;
 * pre-clear adopted 2026-12-23). One row per (account, post,
 * metric, observation): an incremental snapshot of a number a
 * platform's official API actually returned, taken by the
 * analytics ingestion service. The honesty rules live in the
 * shape of the table:
 *
 * - A stored row ALWAYS holds a real measured value. A metric a
 *   platform does not report is never written as zero — it is
 *   absent, and the report renders the absence as `unavailable`
 *   (A30: null vs zero, proven by fixtures).
 * - `publishedAt` (when the post went out) and `observedAt`
 *   (when this number was read) are different fields and stay
 *   different, so a platform restating its numbers adds a new
 *   row and never rewrites history; the read model takes the
 *   latest observation, so restatements never double-count.
 * - `dimension` separates organic from paid. Nothing writes
 *   `paid` until SOI-11 (held, optional) exists; every row is
 *   `unknown` until a source can honestly label it — the
 *   separation is in the data now so nothing gets quietly
 *   blended later.
 * - No message content of any kind is stored here — counts and
 *   timestamps only. DM content never enters analytics.
 *
 * Rows are written only by the analytics ingestion service —
 * never by clients directly.
 */
export const SocialMetricSnapshots: CollectionConfig = {
  slug: 'social-metric-snapshots',
  admin: { useAsTitle: 'metric', group: 'Social Studio' },
  access: {
    read: operatorSiteReadAccess,
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  indexes: [{ fields: ['dedupeKey'], unique: true }],
  fields: [
    ...ownerFields(),
    {
      name: 'account',
      type: 'relationship',
      relationTo: 'social-accounts' as never,
      required: true,
      index: true,
    },
    {
      name: 'externalPost',
      type: 'relationship',
      relationTo: 'external-posts' as never,
      index: true,
      admin: {
        description:
          'The delivery this metric describes. Null for account-level metrics (follower / post counts read from the account’s own public profile).',
      },
    },
    {
      name: 'network',
      type: 'select',
      required: true,
      options: networks,
      index: true,
    },
    {
      name: 'metric',
      type: 'select',
      required: true,
      options: [
        'impressions',
        'reach',
        'views',
        'clicks',
        'likes',
        'comments',
        'shares',
        'saves',
        'followersCount',
        'postsCount',
      ],
      admin: {
        description:
          'The canonical metric key. Each network reports only the metrics its API genuinely returns (the ingestion support matrix); a metric absent for a post means unavailable, never zero.',
      },
    },
    {
      name: 'value',
      type: 'number',
      required: true,
      admin: {
        description:
          'The measured value at observation time. Always a real number the platform returned.',
      },
    },
    {
      name: 'valueKind',
      type: 'select',
      required: true,
      defaultValue: 'cumulative',
      options: ['cumulative', 'delta'],
      admin: {
        description:
          'cumulative: the platform’s running total for the post at observation time (the read model takes the latest). delta: an increment over the row’s window. Platform post metrics are cumulative today.',
      },
    },
    {
      name: 'dimension',
      type: 'select',
      required: true,
      defaultValue: 'unknown',
      options: ['organic', 'paid', 'unknown'],
      admin: {
        description:
          'Paid stays separate from organic in the data (charter §SOI-09). Ad operations are SOI-11 (held); until a source can honestly label a row, it is `unknown`, never silently organic.',
      },
    },
    { name: 'publishedAt', type: 'date' },
    { name: 'observedAt', type: 'date', required: true, index: true },
    { name: 'windowStart', type: 'date' },
    { name: 'windowEnd', type: 'date' },
    {
      name: 'dedupeKey',
      type: 'text',
      required: true,
      admin: {
        description:
          'account + remote post (or profile) + metric + observation instant. Re-running the same poll converges on this key instead of duplicating the snapshot.',
      },
    },
    {
      name: 'raw',
      type: 'json',
      admin: {
        description:
          'The provider’s raw metric payload for this observation, kept for audit. Platform metric fields only — never message content.',
      },
    },
  ],
}

/**
 * SOI-09 — saved analytics reports and generated summaries. A
 * row is either an operator-saved report configuration (with
 * its last generated aggregate payload) or a scheduled weekly
 * summary written by the summary job (config.kind =
 * `weekly-summary`, dedupe-convergent per site + ISO week).
 * Payloads are aggregates only — counts, rates and timestamps;
 * no message bodies ever enter a report, a chart or an export
 * (charter §11 failure model: a private message appearing in
 * analytics is a fail-closed defect).
 */
export const SocialAnalyticsReports: CollectionConfig = {
  slug: 'social-analytics-reports',
  admin: { useAsTitle: 'label', group: 'Social Studio' },
  access: {
    read: operatorSiteReadAccess,
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    ...ownerFields(),
    { name: 'label', type: 'text', required: true },
    {
      name: 'config',
      type: 'json',
      defaultValue: {},
      admin: {
        description:
          'Report configuration: { kind: "saved" | "weekly-summary", windowDays, week (ISO week key for summaries) }.',
      },
    },
    { name: 'lastGeneratedAt', type: 'date' },
    {
      name: 'lastReport',
      type: 'json',
      admin: {
        description: 'The last generated aggregate report payload. Aggregates only — no content.',
      },
    },
    {
      name: 'createdBy',
      type: 'relationship',
      relationTo: 'users',
      index: true,
      admin: {
        description: 'The operator who saved the report. Null for job-written weekly summaries.',
      },
    },
  ],
}

/**
 * SOI-09 — per-site analytics settings. One row per site. The
 * weekly summary is ON by default (adopted 2026-12-23): a site
 * with no row is treated as enabled, because the numbers only
 * help if they arrive without the owner going looking. X reads
 * are pay-per-use: `xReadCapUsd` is the owner’s hard cap and X
 * analytics stays off until it is set (Dec 18 ruling, carried
 * through SOI-07 into SOI-09 unchanged). No tier gates live
 * here — packaging is SOI-12’s call.
 */
export const SocialAnalyticsSettings: CollectionConfig = {
  ...base('social-analytics-settings', 'id'),
  indexes: [{ fields: ['site'], unique: true }],
  fields: [
    ...ownerFields(),
    {
      name: 'weeklySummaryEnabled',
      type: 'checkbox',
      defaultValue: true,
      admin: {
        description:
          'SOI-09 (adopted 2026-12-23): the scheduled weekly analytics summary for this site. On by default; the summary is built from aggregates only — no message content, ever.',
      },
    },
    {
      name: 'xReadCapUsd',
      type: 'number',
      admin: {
        description:
          'The owner’s hard cap (USD) for metered X reads. X analytics stays off until a cap is recorded here — no cap, no paid reads (Dec 18 ruling).',
      },
    },
  ],
}

/**
 * SOI-10 — advocacy library items (charter §8 SOI-10; gate A34).
 * Curated, APPROVED, PUBLIC content a volunteer advocate may
 * share. The shareability rules live in the shape of the row and
 * in the advocacy service's eligibility check, never in the UI
 * alone: an item is shareable only when status is `approved`,
 * visibility is `public` and the destination is a safe same-site
 * path (re-validated at share time with the redirect manager's
 * discipline, the ACQ-01C rule). Members-only or draft material
 * can be curated here but can never be handed out as a share
 * card. Destinations are first-party kinds only — website
 * content, an event, a product, a support/FAQ page, the
 * community, or onboarding — never an external URL.
 */
export const SocialAdvocacyItems: CollectionConfig = {
  ...base('social-advocacy-items', 'title'),
  fields: [
    ...ownerFields(),
    { name: 'title', type: 'text', required: true },
    {
      name: 'summary',
      type: 'textarea',
      admin: {
        description:
          'What this item is, in the operator’s words. Shown on the share card; never sent anywhere by itself.',
      },
    },
    {
      name: 'destinationKind',
      type: 'select',
      required: true,
      options: ['content', 'event', 'product', 'support', 'faq', 'community', 'onboarding'],
      index: true,
      admin: {
        description:
          'The kind of first-party destination this item points at (charter §8 SOI-10). Support/FAQ items double as reusable landing content for the inbox-to-first-party handoff.',
      },
    },
    {
      name: 'destinationPath',
      type: 'text',
      required: true,
      admin: {
        description:
          'The same-site destination path (e.g. /articles/welcome, /support/faq). Validated as a safe same-site path by the advocacy service at share time; external URLs are refused.',
      },
    },
    {
      name: 'campaign',
      type: 'relationship',
      relationTo: 'campaigns' as never,
      index: true,
      admin: {
        description:
          'The ACQ campaign this item belongs to, when it belongs to one. Attribution rides the existing ACQ contracts — no second campaign engine.',
      },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'draft',
      options: ['draft', 'approved', 'archived'],
      index: true,
      admin: {
        description:
          'Only `approved` items can be shared. Approval is an operator act, recorded here.',
      },
    },
    {
      name: 'visibility',
      type: 'select',
      required: true,
      defaultValue: 'public',
      options: ['public', 'members-only'],
      admin: {
        description:
          'Only `public` items can be shared. Members-only material is never scheduled or handed out publicly (the SOI-06 rule, carried into advocacy).',
      },
    },
    {
      name: 'shareText',
      type: 'textarea',
      admin: {
        description:
          'The suggested share wording. Advocates may edit it freely before sharing — it is a starting point, never a script they must post verbatim.',
      },
    },
    {
      name: 'variants',
      type: 'json',
      defaultValue: [],
      admin: {
        description:
          'Editable wording variants the advocate can choose between: an array of { label, text }. Validated by the advocacy service when a share card is built.',
      },
    },
  ],
}

/**
 * SOI-10 — advocacy enrollments (charter §8 SOI-10; gate A34).
 * One row per (site, participant). Participation is voluntary:
 * a row exists only because the participant opted in (themselves
 * or by accepting an operator invite through the service), and
 * opt-out is a status flip the service applies immediately —
 * after it, the eligibility check refuses every new share for
 * that participant. No posting quota, no leaderboard and no
 * incentive field exists here by design: paid incentives and
 * commission changes need a separate owner decision and are NOT
 * part of this pass. The participant is named by type + id so a
 * staff user and a first-party member stay distinct identities;
 * neither is ever a provider identity, and no personal external
 * account is connected or granted by enrolling.
 *
 * Rows are written only by the advocacy service.
 */
export const SocialAdvocacyEnrollments: CollectionConfig = {
  slug: 'social-advocacy-enrollments',
  admin: { useAsTitle: 'participantId', group: 'Social Studio' },
  access: {
    read: operatorSiteReadAccess,
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  indexes: [{ fields: ['site', 'participantType', 'participantId'], unique: true }],
  fields: [
    ...ownerFields(),
    {
      name: 'participantType',
      type: 'select',
      required: true,
      options: ['staff', 'member'],
      index: true,
      admin: {
        description:
          'Staff advocates are `users`; member advocates are first-party `members`. The two identities are never merged.',
      },
    },
    {
      name: 'participantId',
      type: 'text',
      required: true,
      index: true,
      admin: {
        description:
          'The participant’s id in the collection named by participantType. An id only — no provider identity is stored or linked by enrolling.',
      },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'opted-in',
      options: ['opted-in', 'opted-out'],
      index: true,
      admin: {
        description:
          'Opt-out takes effect immediately: the share eligibility check reads this status at share time, not a cached copy.',
      },
    },
    { name: 'optedInAt', type: 'date' },
    { name: 'optedOutAt', type: 'date' },
  ],
}

/**
 * SOI-10 — recorded advocacy shares (charter §8 SOI-10; gate
 * A34). One row per share action an opted-in advocate chose to
 * record: the item, the variant wording they used (their edit,
 * not the library text), the method (they copied it, or used
 * their device’s native share sheet) and the ACQ-01C tracked
 * link minted for that share.
 *
 * HONESTY RULE, in the shape of the data: a row proves only that
 * the advocate took the share card. It is NOT proof the post was
 * delivered on any platform, and it is never counted as a
 * conversion — conversions are evidenced only by the trusted
 * first-party events the analytics module already counts
 * (ACQ-01F). There is deliberately no delivery or receipt field
 * here to fabricate into.
 *
 * Rows are written only by the advocacy service.
 */
export const SocialAdvocacyShares: CollectionConfig = {
  slug: 'social-advocacy-shares',
  admin: { useAsTitle: 'linkKey', group: 'Social Studio' },
  access: {
    read: operatorSiteReadAccess,
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    ...ownerFields(),
    {
      name: 'item',
      type: 'relationship',
      relationTo: 'social-advocacy-items' as never,
      required: true,
      index: true,
    },
    {
      name: 'enrollment',
      type: 'relationship',
      relationTo: 'social-advocacy-enrollments' as never,
      required: true,
      index: true,
    },
    {
      name: 'trackedLink',
      type: 'relationship',
      relationTo: 'acquisition-links' as never,
      index: true,
      admin: {
        description:
          'The ACQ-01C tracked link minted for this share. Visits are counted by that service’s human-visit discipline, never here.',
      },
    },
    {
      name: 'linkKey',
      type: 'text',
      required: true,
      index: true,
      admin: { description: 'The tracked link’s opaque key (trk_…), copied for reporting joins.' },
    },
    {
      name: 'method',
      type: 'select',
      required: true,
      options: ['manual-copy', 'native-share'],
      admin: {
        description:
          'How the advocate took the card: copied it themselves, or used the native share sheet. Both are the advocate’s own action on their own account — Renegade never posts for them.',
      },
    },
    {
      name: 'variantLabel',
      type: 'text',
      admin: { description: 'The library variant the advocate started from, when they used one.' },
    },
    {
      name: 'sharedText',
      type: 'textarea',
      admin: {
        description:
          'The wording the advocate actually used (their edit). Kept so the report can show real wording, never presented as a delivered post.',
      },
    },
    { name: 'recordedAt', type: 'date', required: true, index: true },
  ],
}

/**
 * SOI-10 — inbox-to-first-party handoffs (charter §8 SOI-10;
 * gate A35). An operator working an external conversation offers
 * ONE eligible first-party destination; the visitor initiates
 * the visit themselves and signs up / consents through the
 * existing native flow. The handoff records the offer and the
 * visitor-initiated steps only.
 *
 * CONSENT RULE, in the shape of the data: `marketingConsent` is
 * always false on this record and the service refuses to write
 * any other value — a public or DM reply never consents anyone
 * to email marketing. Marketing consent exists only where the
 * existing consent service records it, earned in the native
 * flow. Contact linking is likewise explicit-only: it happens
 * only when the visitor themselves consents to it in that flow,
 * recorded by `contactLinkConsented` + the participant id they
 * linked — never inferred from a conversation.
 *
 * Rows are written only by the advocacy service.
 */
export const SocialAdvocacyHandoffs: CollectionConfig = {
  slug: 'social-advocacy-handoffs',
  admin: { useAsTitle: 'destinationPath', group: 'Social Studio' },
  access: {
    read: operatorSiteReadAccess,
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    ...ownerFields(),
    {
      name: 'conversation',
      type: 'relationship',
      relationTo: 'social-conversations' as never,
      index: true,
      admin: {
        description:
          'The external conversation this handoff was offered from, when it came from the inbox. The conversation’s content is never copied here.',
      },
    },
    {
      name: 'item',
      type: 'relationship',
      relationTo: 'social-advocacy-items' as never,
      index: true,
      admin: {
        description:
          'The approved advocacy item whose destination was offered, when the offer used the library (support/FAQ items are the usual case).',
      },
    },
    {
      name: 'destinationKind',
      type: 'select',
      required: true,
      options: ['content', 'event', 'product', 'support', 'faq', 'community', 'onboarding'],
      index: true,
    },
    {
      name: 'destinationPath',
      type: 'text',
      required: true,
      admin: {
        description:
          'The same-site destination offered. Validated as a safe same-site path at offer time; external URLs are refused.',
      },
    },
    {
      name: 'trackedLink',
      type: 'relationship',
      relationTo: 'acquisition-links' as never,
      index: true,
      admin: {
        description: 'The ACQ-01C tracked link minted for this offer (channel `advocacy-handoff`).',
      },
    },
    {
      name: 'linkKey',
      type: 'text',
      index: true,
      admin: { description: 'The tracked link’s opaque key (trk_…), copied for reporting joins.' },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'offered',
      options: ['offered', 'initiated', 'participated'],
      index: true,
      admin: {
        description:
          'offered: the operator offered the link. initiated: the visitor themselves followed it (a countable human visit). participated: a trusted first-party event evidenced participation. A status is never advanced by the operator’s say-so.',
      },
    },
    {
      name: 'marketingConsent',
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description:
          'Always false. A conversation, a reply or a handoff NEVER consents anyone to email marketing; consent is earned only in the native signup flow and recorded by the consent service.',
      },
    },
    {
      name: 'contactLinkConsented',
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description:
          'True only when the visitor explicitly consented to link their contact in the native flow.',
      },
    },
    {
      name: 'linkedParticipantId',
      type: 'text',
      admin: {
        description:
          'The first-party participant id the visitor linked, only when contactLinkConsented is true.',
      },
    },
    { name: 'offeredAt', type: 'date', required: true, index: true },
    { name: 'initiatedAt', type: 'date' },
    { name: 'participatedAt', type: 'date' },
  ],
}

/**
 * SOI-10 — per-site advocacy settings. One row per site. The
 * program is OFF until the owner turns it on (an absent row
 * reads as disabled): advocacy recruits people’s own voices, so
 * it starts only on an explicit owner act. Staff and member
 * participation can be opened independently. No tier gates, no
 * quotas and no incentive settings live here — quotas are
 * forbidden by the charter and incentives need a separate owner
 * decision.
 */
export const SocialAdvocacySettings: CollectionConfig = {
  ...base('social-advocacy-settings', 'id'),
  indexes: [{ fields: ['site'], unique: true }],
  fields: [
    ...ownerFields(),
    {
      name: 'enabled',
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description:
          'SOI-10: the advocacy program for this site. Off until the owner turns it on; an absent row reads as off.',
      },
    },
    {
      name: 'staffAdvocatesEnabled',
      type: 'checkbox',
      defaultValue: true,
      admin: {
        description: 'Whether staff (users) may opt in as advocates when the program is on.',
      },
    },
    {
      name: 'memberAdvocatesEnabled',
      type: 'checkbox',
      defaultValue: true,
      admin: {
        description: 'Whether first-party members may opt in as advocates when the program is on.',
      },
    },
  ],
}

/**
 * SOI-12 — per-site social operations release settings
 * (charter §8 SOI-12; gates A39–A42). One row per site holding
 * the workspace-level switches and administrator defaults the
 * release pass adds on top of the per-surface settings that
 * already exist (inbox settings, analytics settings, advocacy
 * settings, per-stream alert configs, per-account transport
 * budgets — none of those are duplicated here):
 *
 * - `demoModeEnabled` — demo fixture mode. A site in demo mode
 *   is a demonstration site: the workspace marks it visibly and
 *   its numbers are never presented as, or mixed into, a live
 *   site's analytics (the release overview is strictly per-site
 *   and carries the demo flag on every figure).
 * - `operationsPaused` + `operationsPausedAt` — the incident
 *   kill switch. Engaging it holds every pending queue item for
 *   the site through the SOI-06 pause machinery (held, never
 *   rerouted) and the release service records the act; releasing
 *   the switch never auto-resumes held work — an operator
 *   resumes deliberately, item scope by scope.
 * - `onboardingCompletedAt` — when the workspace onboarding
 *   wizard was last completed for this site (absent = not yet).
 * - `inboundPollIntervalMinutes` — the account schedule default:
 *   minutes between inbound polls for this site's accounts
 *   (the SOI-02 poll runtime reads it when it stamps the next
 *   run; absent row = the runtime default of 5).
 * - `inboundEnvelopeRetentionDays` — how long inbound envelopes
 *   are retained for this site. The retention job may only ever
 *   SHORTEN retention against the envelope's stamped expiry,
 *   never extend it: the stamped expiry is a privacy ceiling.
 * - `defaultAlertDailyCap` — the site default daily alert cap
 *   stamped onto NEW listening streams that do not carry their
 *   own cap (SOI-07 alert discipline reads the stream's own
 *   config thereafter).
 *
 * There is deliberately NO plan/tier field here: whether the
 * $8 taste / $14 whole-thing plan limits are ever enforced
 * inside the product is an open owner decision (recorded in the
 * SOI-12 release report); the shipped software stays ungated
 * exactly as the prior passes built it.
 */
export const SocialReleaseSettings: CollectionConfig = {
  ...base('social-release-settings', 'id'),
  indexes: [{ fields: ['site'], unique: true }],
  fields: [
    ...ownerFields(),
    {
      name: 'demoModeEnabled',
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description:
          'SOI-12: demo fixture mode for this site. The social workspace marks a demo site visibly, and demo figures are never mixed into a live site’s analytics.',
      },
    },
    {
      name: 'operationsPaused',
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description:
          'SOI-12: the incident kill switch. When on, every pending queue item for this site is held (paused, never rerouted) and the workspace reports operations as paused. Turning it off does not resume held work by itself.',
      },
    },
    {
      name: 'operationsPausedAt',
      type: 'date',
      admin: {
        description: 'When the kill switch was last engaged for this site.',
      },
    },
    {
      name: 'onboardingCompletedAt',
      type: 'date',
      admin: {
        description:
          'When the social operations onboarding wizard was last completed for this site. Empty means the wizard has not been completed.',
      },
    },
    {
      name: 'inboundPollIntervalMinutes',
      type: 'number',
      defaultValue: 5,
      min: 1,
      admin: {
        description:
          'Minutes between inbound polls for this site’s connected accounts (the account schedule). The runtime default is 5 when no row exists.',
      },
    },
    {
      name: 'inboundEnvelopeRetentionDays',
      type: 'number',
      defaultValue: 30,
      min: 1,
      admin: {
        description:
          'Days inbound envelopes are retained for this site. Can only shorten retention against an envelope’s stamped expiry, never extend it.',
      },
    },
    {
      name: 'defaultAlertDailyCap',
      type: 'number',
      defaultValue: 5,
      min: 0,
      admin: {
        description:
          'Default daily alert cap stamped onto new listening streams for this site that do not set their own cap.',
      },
    },
  ],
}
