import type { CollectionConfig } from 'payload'

// AI records are operated through scoped routes. Payload's generic REST and admin
// collection endpoints must not expose credentials or bypass proposal review.
const denied = () => false

export const AiConnections: CollectionConfig = {
  slug: 'ai-connections',
  admin: { hidden: true },
  access: { create: denied, read: denied, update: denied, delete: denied },
  fields: [
    { name: 'site', type: 'relationship', relationTo: 'sites', required: true, index: true },
    { name: 'publication', type: 'relationship', relationTo: 'publications', index: true },
    { name: 'label', type: 'text', required: true },
    { name: 'providerKey', type: 'text', required: true },
    { name: 'endpoint', type: 'text', required: true },
    { name: 'model', type: 'text', required: true },
    { name: 'models', type: 'json', required: true },
    { name: 'capabilities', type: 'json', required: true },
    { name: 'allowedTasks', type: 'json', required: true },
    { name: 'status', type: 'text', required: true },
    { name: 'lastError', type: 'text' },
    { name: 'lastTestedAt', type: 'date' },
    { name: 'perTaskUsd', type: 'number', required: true },
    { name: 'monthlyUsd', type: 'number', required: true },
    { name: 'maxInputTokens', type: 'number', required: true },
    { name: 'maxOutputTokens', type: 'number', required: true },
    { name: 'requestsPerMinute', type: 'number', required: true, defaultValue: 60 },
    { name: 'inputUsdPer1k', type: 'number', required: true },
    { name: 'outputUsdPer1k', type: 'number', required: true },
    { name: 'budgetMonth', type: 'text' },
    { name: 'spentMonthUsd', type: 'number', required: true, defaultValue: 0 },
    { name: 'leaseUntil', type: 'date' },
    { name: 'leaseId', type: 'text' },
    { name: 'leasedCostUsd', type: 'number', required: true, defaultValue: 0 },
    { name: 'createdBy', type: 'relationship', relationTo: 'users', required: true },
  ],
}

export const AiCredentials: CollectionConfig = {
  slug: 'ai-credentials',
  admin: { hidden: true },
  access: { create: denied, read: denied, update: denied, delete: denied },
  fields: [
    {
      name: 'connection',
      type: 'relationship',
      relationTo: 'ai-connections' as never,
      required: true,
      unique: true,
    },
    { name: 'envelope', type: 'json', required: true },
  ],
}

/**
 * AI-EDIT slice 1 — one owner edit request and its draft lifecycle:
 * awaiting-email-confirmation (email-in only) → draft → applied |
 * declined → undone, plus the honest refusal states (no-provider,
 * no-budget, rate-limited, failed) recorded instead of faked.
 * `draftHash` binds approval to the exact draft shown (SOI-06
 * discipline); `before` is the snapshot undo restores. Written only
 * by the ai-edit service — never by clients directly.
 */
export const AiEditRequests: CollectionConfig = {
  slug: 'ai-edit-requests',
  admin: { hidden: true },
  access: { create: denied, read: denied, update: denied, delete: denied },
  fields: [
    { name: 'site', type: 'relationship', relationTo: 'sites', required: true, index: true },
    {
      name: 'connection',
      type: 'relationship',
      relationTo: 'ai-connections' as never,
      index: true,
    },
    { name: 'prompt', type: 'textarea', required: true },
    {
      name: 'source',
      type: 'select',
      required: true,
      defaultValue: 'admin',
      options: ['admin', 'email'],
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'draft',
      options: [
        'awaiting-email-confirmation',
        'draft',
        'applied',
        'declined',
        'undone',
        'no-provider',
        'no-budget',
        'rate-limited',
        'failed',
      ],
    },
    {
      name: 'kind',
      type: 'select',
      options: ['update-content', 'create-content', 'swap-image'],
    },
    { name: 'targetCollection', type: 'text', required: true, defaultValue: 'content' },
    { name: 'targetId', type: 'text', index: true },
    { name: 'targetUpdatedAt', type: 'date' },
    { name: 'proposal', type: 'json' },
    { name: 'before', type: 'json' },
    { name: 'draftHash', type: 'text', index: true },
    { name: 'emailSender', type: 'text' },
    { name: 'confirmationTokenHash', type: 'text' },
    { name: 'confirmationExpiresAt', type: 'date' },
    { name: 'usage', type: 'json' },
    { name: 'auditId', type: 'text', required: true },
    { name: 'failureCode', type: 'text' },
    { name: 'requestedBy', type: 'relationship', relationTo: 'users' },
    { name: 'decidedBy', type: 'relationship', relationTo: 'users' },
    { name: 'decidedAt', type: 'date' },
    { name: 'undoneBy', type: 'relationship', relationTo: 'users' },
    { name: 'undoneAt', type: 'date' },
    { name: 'createdContentId', type: 'text' },
  ],
}

/**
 * AI-EDIT slice 1 — spend ledger (default 5), shaped on the social
 * §9 ledger (`social-api-spend`): one row per provider call, keyed
 * by a unique intent key so no retry can double-spend, reserved
 * before the call and settled at the actual cost after it. The
 * gateway budget lease on `ai-connections` remains the cap
 * enforcement; this ledger is the owner's readable record of
 * every call and its cost.
 */
export const AiEditSpendLedger: CollectionConfig = {
  slug: 'ai-edit-spend',
  admin: { hidden: true },
  access: { create: denied, read: denied, update: denied, delete: denied },
  fields: [
    { name: 'site', type: 'relationship', relationTo: 'sites', required: true, index: true },
    {
      name: 'connection',
      type: 'relationship',
      relationTo: 'ai-connections' as never,
      index: true,
    },
    {
      name: 'request',
      type: 'relationship',
      relationTo: 'ai-edit-requests' as never,
      index: true,
    },
    { name: 'intentKey', type: 'text', required: true, unique: true, index: true },
    { name: 'estimatedUsd', type: 'number', required: true, defaultValue: 0 },
    { name: 'actualUsd', type: 'number' },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'reserved',
      options: ['reserved', 'settled', 'waived', 'unknown'],
    },
    { name: 'note', type: 'text' },
  ],
}

export const AiProposals: CollectionConfig = {
  slug: 'ai-proposals',
  admin: { hidden: true },
  access: { create: denied, read: denied, update: denied, delete: denied },
  fields: [
    { name: 'site', type: 'relationship', relationTo: 'sites', required: true, index: true },
    {
      name: 'connection',
      type: 'relationship',
      relationTo: 'ai-connections' as never,
      index: true,
    },
    { name: 'task', type: 'text', required: true },
    { name: 'targetCollection', type: 'text', required: true },
    { name: 'targetId', type: 'text', required: true, index: true },
    { name: 'targetUpdatedAt', type: 'date', required: true },
    { name: 'status', type: 'text', required: true },
    { name: 'original', type: 'json' },
    { name: 'output', type: 'json' },
    { name: 'contextPreview', type: 'json', required: true },
    { name: 'usage', type: 'json' },
    { name: 'auditId', type: 'text', required: true },
    { name: 'requestedBy', type: 'relationship', relationTo: 'users', required: true },
    { name: 'decidedBy', type: 'relationship', relationTo: 'users' },
    { name: 'decidedAt', type: 'date' },
    { name: 'failureCode', type: 'text' },
    { name: 'application', type: 'json' },
  ],
}
