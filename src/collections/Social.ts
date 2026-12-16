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
      options: ['post', 'link-post', 'read', 'search', 'other'],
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
