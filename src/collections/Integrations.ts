import type { CollectionConfig, Field } from 'payload'
import {
  operatorSiteCreateAccess,
  operatorSiteReadAccess,
  operatorSiteUpdateAccess,
  operatorRelatedSiteAccess,
} from '../modules/operations/operator-grants'

const scopeFields: Field[] = [
  { name: 'site', type: 'relationship', relationTo: 'sites', required: true, index: true },
  { name: 'publication', type: 'relationship', relationTo: 'publications', index: true },
  { name: 'space', type: 'relationship', relationTo: 'spaces', index: true },
]

const base = (slug: string, title: string): CollectionConfig => ({
  slug,
  admin: { useAsTitle: title, group: 'Integrations' },
  access: {
    create: operatorSiteCreateAccess,
    delete: operatorSiteReadAccess,
    read: operatorSiteReadAccess,
    update: operatorSiteUpdateAccess,
  },
  fields: [],
})

/** Machine credentials contain a one-way digest only. The clear token is never recoverable. */
export const ApiClients: CollectionConfig = {
  ...base('api-clients', 'name'),
  fields: [
    ...scopeFields,
    { name: 'name', type: 'text', required: true },
    { name: 'tokenPrefix', type: 'text', required: true, unique: true, index: true },
    { name: 'tokenHash', type: 'text', required: true, admin: { readOnly: true } },
    { name: 'scopes', type: 'json', required: true, defaultValue: [] },
    { name: 'expiresAt', type: 'date' },
    { name: 'revokedAt', type: 'date' },
    { name: 'lastUsedAt', type: 'date', admin: { readOnly: true } },
  ],
}

/** Webhook secrets resolve from a secret manager reference; they are never returned by Payload. */
export const WebhookSubscriptions: CollectionConfig = {
  ...base('webhook-subscriptions', 'target'),
  fields: [
    ...scopeFields,
    { name: 'events', type: 'json', required: true, defaultValue: [] },
    { name: 'target', type: 'text', required: true },
    { name: 'secretRef', type: 'text', required: true, admin: { readOnly: true } },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'active',
      options: ['active', 'disabled'],
    },
    { name: 'failureCount', type: 'number', required: true, defaultValue: 0 },
    { name: 'rotatedAt', type: 'date' },
  ],
}

export const WebhookDeliveries: CollectionConfig = {
  ...base('webhook-deliveries', 'eventId'),
  access: operatorRelatedSiteAccess('subscription.site', 'webhook-subscriptions'),
  fields: [
    {
      name: 'subscription',
      type: 'relationship',
      relationTo: 'webhook-subscriptions' as never,
      required: true,
      index: true,
    },
    { name: 'eventId', type: 'text', required: true, index: true },
    { name: 'eventType', type: 'text', required: true },
    /** A privacy-safe, versioned envelope retained solely for retry and manual redelivery. */
    { name: 'payload', type: 'json', required: true },
    { name: 'idempotencyKey', type: 'text', required: true, unique: true },
    {
      name: 'state',
      type: 'select',
      required: true,
      defaultValue: 'queued',
      options: ['queued', 'delivered', 'retrying', 'dead-letter'],
    },
    { name: 'attempts', type: 'number', required: true, defaultValue: 0 },
    { name: 'nextAttemptAt', type: 'date' },
    { name: 'redactedResponse', type: 'textarea' },
    { name: 'lastError', type: 'textarea', admin: { readOnly: true } },
  ],
}

export const IntegrationAuditEvents: CollectionConfig = {
  ...base('integration-audit-events', 'action'),
  fields: [
    ...scopeFields,
    { name: 'action', type: 'text', required: true, index: true },
    { name: 'client', type: 'relationship', relationTo: 'api-clients' as never, index: true },
    { name: 'subject', type: 'json' },
    { name: 'outcome', type: 'select', required: true, options: ['allowed', 'denied', 'failed'] },
    { name: 'occurredAt', type: 'date', required: true },
  ],
}

/**
 * RC4-12 (#72): durable extension lifecycle records. Extensions are
 * installation-scoped, not site-scoped, so this collection carries no site
 * relationship; the manifest snapshot is stored verbatim as JSON.
 */
export const ExtensionRecords: CollectionConfig = {
  ...base('extension-records', 'key'),
  fields: [
    { name: 'key', type: 'text', required: true, unique: true, index: true },
    { name: 'manifest', type: 'json', required: true },
    { name: 'source', type: 'text', required: true },
    {
      name: 'state',
      type: 'select',
      required: true,
      defaultValue: 'discovered',
      options: [
        'discovered',
        'compatible',
        'incompatible',
        'installed',
        'disabled',
        'enabled',
        'degraded',
        'update-available',
        'failed',
      ],
    },
    { name: 'diagnostics', type: 'json', required: true, defaultValue: [] },
    { name: 'permissionsReviewed', type: 'json', required: true, defaultValue: [] },
    { name: 'grantedPermissions', type: 'json', required: true, defaultValue: [] },
    // A02 lifecycle truth: candidate vs approved manifest digests, the
    // recorded review's reviewer/time, and the fencing generation.
    { name: 'candidateDigest', type: 'text' },
    { name: 'approvedDigest', type: 'text' },
    // A06-fix staged-upgrade truth: the recorded review of a staged
    // successor candidate (digest + approved permissions + reviewer),
    // and the release the last upgrade replaced (manifest + its review
    // binding) so rollback can restore the record, not just the pointer.
    { name: 'candidateReview', type: 'json' },
    { name: 'previousRelease', type: 'json' },
    { name: 'reviewedBy', type: 'text' },
    { name: 'reviewedAt', type: 'date' },
    { name: 'generation', type: 'number', defaultValue: 0 },
    { name: 'appliedMigrationVersions', type: 'json', required: true, defaultValue: [] },
    { name: 'installedVersion', type: 'text' },
    { name: 'restartRequired', type: 'checkbox', defaultValue: false },
    { name: 'health', type: 'json' },
    { name: 'installedAt', type: 'date' },
    { name: 'updatedVersion', type: 'text' },
    // A06 Extension Center: operator configuration (validated against the
    // manifest's configSchema before it is stored) and the last completed
    // export stamp that gates export-policy uninstalls.
    { name: 'config', type: 'json', defaultValue: {} },
    { name: 'lastExportAt', type: 'date' },
  ],
}

/**
 * EXTENSION-PRO A07: host-owned surface placements. A placement is a
 * stable reference from a host slot (menu, dashboard, settings,
 * account, public theme, Puck) to a contribution ID, with the
 * operator's stored instance props and their props version. Placements
 * are host data: disabling or uninstalling a plugin never deletes
 * them, and rendering falls back per the frozen A01 rules when the
 * contribution is not currently provided.
 */
export const ExtensionSurfacePlacements: CollectionConfig = {
  ...base('extension-surface-placements', 'contributionId'),
  fields: [
    {
      name: 'slot',
      type: 'select',
      required: true,
      index: true,
      options: ['menu', 'dashboard', 'settings', 'account', 'public-theme', 'puck'],
    },
    { name: 'themeSlot', type: 'text' },
    { name: 'contributionId', type: 'text', required: true, index: true },
    { name: 'plugin', type: 'text', required: true, index: true },
    { name: 'siteId', type: 'text', index: true },
    { name: 'props', type: 'json', required: true, defaultValue: {} },
    { name: 'propsVersion', type: 'number', required: true, defaultValue: 1 },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'draft',
      options: ['draft', 'published'],
    },
    { name: 'position', type: 'number', required: true, defaultValue: 0 },
  ],
}

/**
 * EXTENSION-PRO A07: scoped plugin storage for versioned custom
 * records. One generic collection serves every plugin's record
 * definitions — records are validated by the surface service against
 * the definition version they were written under, scoped by
 * (plugin, definition, site), and never become Payload schema: no
 * runtime schema injection, per the workbook contract.
 */
export const ExtensionCustomRecords: CollectionConfig = {
  ...base('extension-custom-records', 'recordKey'),
  fields: [
    { name: 'plugin', type: 'text', required: true, index: true },
    { name: 'definition', type: 'text', required: true, index: true },
    { name: 'definitionVersion', type: 'number', required: true, defaultValue: 1 },
    { name: 'siteId', type: 'text', index: true },
    { name: 'recordKey', type: 'text', required: true, index: true },
    { name: 'data', type: 'json', required: true, defaultValue: {} },
    { name: 'revision', type: 'number', required: true, defaultValue: 1 },
  ],
}

/**
 * EXTENSION-PRO A08: workflow subscriptions. A subscription is the
 * operator's persisted decision to run one code-registered workflow
 * binding for a site, with the grants approved for it and the approval
 * state a sensitive binding requires. Bindings themselves are code
 * (registered next to their extension); only subscriptions persist.
 * The site is a `siteId` text field, as in the A07 collections —
 * subscriptions are deployment data, not Payload schema.
 */
export const ExtensionWorkflowSubscriptions: CollectionConfig = {
  ...base('extension-workflow-subscriptions', 'bindingId'),
  fields: [
    { name: 'bindingId', type: 'text', required: true, index: true },
    { name: 'plugin', type: 'text', required: true, index: true },
    { name: 'siteId', type: 'text', index: true },
    { name: 'enabled', type: 'checkbox', defaultValue: true },
    { name: 'approvedGrants', type: 'json', required: true, defaultValue: [] },
    {
      name: 'approval',
      type: 'select',
      required: true,
      defaultValue: 'not-required',
      options: ['not-required', 'pending', 'approved', 'denied'],
    },
    // A08-fix-2 (F-09): the recorded actor who subscribed; workflow
    // runs execute under this identity. Nullable: subscriptions
    // persisted before the field existed have no recorded actor.
    { name: 'actorId', type: 'text' },
    { name: 'config', type: 'json', defaultValue: {} },
    { name: 'lastScheduledAt', type: 'date' },
    { name: 'revision', type: 'number', required: true, defaultValue: 1 },
  ],
}

/**
 * EXTENSION-PRO A08: workflow runs — the durable journal behind the
 * `extension-workflow-run` Payload task. A run row carries the
 * sanitized input, the lifecycle generation + approved digest and
 * grant coverage captured when it queued, its tool-call records and
 * its dispatch outcome, so replaying the job re-enters the state
 * machine without ever producing a second side effect.
 */
export const ExtensionWorkflowRuns: CollectionConfig = {
  ...base('extension-workflow-runs', 'idempotencyKey'),
  fields: [
    { name: 'subscriptionId', type: 'text', required: true, index: true },
    { name: 'bindingId', type: 'text', required: true, index: true },
    { name: 'plugin', type: 'text', required: true, index: true },
    { name: 'siteId', type: 'text', index: true },
    {
      name: 'triggerKind',
      type: 'select',
      required: true,
      options: ['event', 'schedule', 'manual'],
    },
    { name: 'triggerEvent', type: 'text' },
    { name: 'input', type: 'json', required: true, defaultValue: {} },
    { name: 'idempotencyKey', type: 'text', required: true, unique: true, index: true },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'queued',
      index: true,
      options: [
        'queued',
        'awaiting-approval',
        'running',
        'completed',
        'failed',
        'dead-letter',
        'cancelled',
      ],
    },
    { name: 'attempts', type: 'number', required: true, defaultValue: 0 },
    {
      name: 'dispatchState',
      type: 'select',
      required: true,
      defaultValue: 'none',
      options: ['none', 'committed'],
    },
    { name: 'output', type: 'json' },
    { name: 'toolCalls', type: 'json', required: true, defaultValue: [] },
    { name: 'generation', type: 'number' },
    { name: 'approvedDigest', type: 'text' },
    { name: 'grantsSnapshot', type: 'json', required: true, defaultValue: [] },
    {
      name: 'approvalStatus',
      type: 'select',
      required: true,
      defaultValue: 'not-required',
      options: ['not-required', 'pending', 'approved', 'denied'],
    },
    { name: 'approvalBy', type: 'text' },
    { name: 'error', type: 'textarea' },
    { name: 'errorCode', type: 'text', index: true },
    { name: 'activityEventId', type: 'text' },
    { name: 'notificationId', type: 'text' },
    { name: 'jobId', type: 'text' },
    { name: 'nextAttemptAt', type: 'date', index: true },
    { name: 'cancelRequested', type: 'checkbox', defaultValue: false },
    { name: 'replayCount', type: 'number', required: true, defaultValue: 0 },
  ],
}

/**
 * EXTENSION-PRO A09: the commerce bridge's settlement fact log. Facts
 * are the CMS's own verified settlement records (the provider's raw
 * webhooks are evidence upstream of this log, never fulfillment
 * itself). Every applied, duplicate, stale and unmatched outcome is
 * retained by fact ID so reconciliation compares by stable ID.
 */
export const ExtensionCommerceFacts: CollectionConfig = {
  ...base('extension-commerce-facts', 'factId'),
  fields: [
    { name: 'factId', type: 'text', required: true, unique: true, index: true },
    {
      name: 'kind',
      type: 'select',
      required: true,
      options: ['settled', 'pending', 'refunded'],
    },
    { name: 'siteId', type: 'text', required: true, index: true },
    { name: 'orderId', type: 'text', required: true, index: true },
    { name: 'revision', type: 'number', required: true, defaultValue: 0 },
    { name: 'amountMinor', type: 'text' },
    { name: 'currency', type: 'text' },
    { name: 'renewal', type: 'checkbox', defaultValue: false },
    { name: 'periodEndsAt', type: 'date' },
    {
      name: 'outcome',
      type: 'select',
      required: true,
      defaultValue: 'applied',
      options: ['applied', 'duplicate', 'stale', 'unmatched'],
    },
    { name: 'occurredAt', type: 'date', required: true },
    { name: 'appliedAt', type: 'date', required: true },
  ],
}

/**
 * EXTENSION-PRO A09: CMS-owned orders for extension-contributed
 * offers. The CMS derives the order ID and the durable fulfillment
 * key (`<orderId>/<lineId>`) server-side; a browser return from a
 * payment redirect never advances an order — only an applied
 * settlement fact does.
 */
export const ExtensionCommerceOrders: CollectionConfig = {
  ...base('extension-commerce-orders', 'orderKey'),
  fields: [
    { name: 'orderKey', type: 'text', required: true, unique: true, index: true },
    { name: 'siteId', type: 'text', required: true, index: true },
    { name: 'accountId', type: 'text', required: true, index: true },
    { name: 'offerId', type: 'text', required: true, index: true },
    { name: 'plugin', type: 'text', index: true },
    { name: 'offerRevision', type: 'text', required: true },
    { name: 'entitlement', type: 'text', required: true },
    { name: 'lineId', type: 'text', required: true },
    { name: 'amountMinor', type: 'text', required: true },
    { name: 'currency', type: 'text', required: true },
    {
      name: 'kind',
      type: 'select',
      required: true,
      options: ['one-time', 'subscription'],
    },
    {
      name: 'state',
      type: 'select',
      required: true,
      defaultValue: 'pending',
      index: true,
      options: ['pending', 'fulfilled', 'paid-pending', 'refunded', 'cancelled'],
    },
    { name: 'checkoutKey', type: 'text', required: true, unique: true, index: true },
    { name: 'factRevision', type: 'number', required: true, defaultValue: 0 },
    { name: 'fulfillmentKey', type: 'text', required: true, unique: true, index: true },
  ],
}

/**
 * EXTENSION-PRO A09: the canonical entitlement ledger. One row per
 * durable fulfillment key — one effective fulfillment per order line.
 * The CMS owns effective entitlement; plugins read it through the
 * scoped host reads, they never write it.
 */
export const ExtensionCommerceEntitlements: CollectionConfig = {
  ...base('extension-commerce-entitlements', 'fulfillmentKey'),
  fields: [
    { name: 'fulfillmentKey', type: 'text', required: true, unique: true, index: true },
    { name: 'siteId', type: 'text', required: true, index: true },
    { name: 'accountId', type: 'text', required: true, index: true },
    { name: 'entitlement', type: 'text', required: true, index: true },
    { name: 'plugin', type: 'text', index: true },
    { name: 'offerId', type: 'text', required: true },
    { name: 'orderId', type: 'text', required: true, index: true },
    { name: 'lineId', type: 'text', required: true },
    {
      name: 'state',
      type: 'select',
      required: true,
      defaultValue: 'active',
      options: ['active', 'revoked'],
    },
    { name: 'sourceFactId', type: 'text', required: true },
    { name: 'startsAt', type: 'date', required: true },
    { name: 'endsAt', type: 'date' },
    { name: 'revokedAt', type: 'date' },
    { name: 'revokeReason', type: 'text' },
    { name: 'revision', type: 'number', required: true, defaultValue: 1 },
  ],
}

/**
 * EXTENSION-PRO A09: the transactional outbox. An event row is
 * appended in the same commit sequence as the entitlement change it
 * announces; delivery is a separate resumable pump, so a restart
 * between commit and delivery loses nothing. `sequence` is the
 * consumer cursor axis for scoped replay.
 */
export const ExtensionCommerceOutbox: CollectionConfig = {
  ...base('extension-commerce-outbox', 'eventKey'),
  fields: [
    { name: 'eventKey', type: 'text', required: true, unique: true, index: true },
    { name: 'sequence', type: 'number', required: true, index: true },
    { name: 'plugin', type: 'text', index: true },
    { name: 'siteId', type: 'text', required: true, index: true },
    { name: 'kind', type: 'text', required: true },
    { name: 'aggregate', type: 'text', required: true, index: true },
    { name: 'revision', type: 'number', required: true, defaultValue: 1 },
    { name: 'body', type: 'json', required: true, defaultValue: {} },
  ],
}

/**
 * EXTENSION-PRO A09: per-consumer delivery rows for outbox events.
 * A row is the delivery cursor made durable: pending rows are the
 * pump's work queue, delivered rows are the ack record, and
 * dead-letter rows are the operator's alert surface.
 */
export const ExtensionCommerceDeliveries: CollectionConfig = {
  ...base('extension-commerce-deliveries', 'deliveryKey'),
  fields: [
    { name: 'deliveryKey', type: 'text', required: true, index: true },
    { name: 'eventId', type: 'text', required: true, index: true },
    { name: 'plugin', type: 'text', required: true, index: true },
    { name: 'siteId', type: 'text', required: true, index: true },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'pending',
      index: true,
      options: ['pending', 'delivered', 'dead-letter'],
    },
    { name: 'attempts', type: 'number', required: true, defaultValue: 0 },
    { name: 'duplicate', type: 'checkbox', defaultValue: false },
    { name: 'lastError', type: 'textarea' },
    { name: 'deliveredAt', type: 'date' },
    // A09-fix-2: closed dead-letter chapters, appended by each
    // operator re-drive — the attempt history stays on the record.
    { name: 'chapters', type: 'json', defaultValue: [] },
  ],
}

/** Durable API write deduplication. Responses are intentionally public-contract shaped. */
export const ApiRequestRecords: CollectionConfig = {
  ...base('api-request-records', 'idempotencyKey'),
  fields: [
    ...scopeFields,
    { name: 'client', type: 'relationship', relationTo: 'api-clients' as never, required: true },
    { name: 'idempotencyKey', type: 'text', required: true, unique: true, index: true },
    { name: 'requestHash', type: 'text' },
    { name: 'method', type: 'text', required: true },
    { name: 'path', type: 'text', required: true },
    { name: 'responseStatus', type: 'number', required: true },
    { name: 'response', type: 'json', required: true },
  ],
}
