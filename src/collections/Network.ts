import type { CollectionConfig, GlobalConfig } from 'payload'

const staffOnly = ({ req }: { req: { user?: { role?: string } | null } }) =>
  ['owner', 'administrator', 'staff'].includes(String(req.user?.role))
const internal = { create: staffOnly, delete: staffOnly, read: staffOnly, update: staffOnly }
const base = (slug: string, title: string): CollectionConfig => ({
  slug,
  admin: { useAsTitle: title, group: 'Network', hidden: true },
  access: internal,
  fields: [],
})
const text = (name: string, required = false) => ({ name, type: 'text' as const, required })

/** Configuration is separate from credentials: private signing keys never enter Payload. */
export const NetworkSettings: GlobalConfig = {
  slug: 'network-settings',
  label: 'Network',
  admin: { group: 'Settings' },
  access: { read: staffOnly, update: ({ req }) => req.user?.role === 'owner' },
  fields: [
    text('canonicalOrigin'),
    { name: 'enabledProtocols', type: 'json', defaultValue: [] },
    {
      name: 'registrationPolicy',
      type: 'select',
      defaultValue: 'closed',
      options: ['closed', 'invite', 'open'],
    },
    {
      name: 'remotePolicy',
      type: 'json',
      defaultValue: { default: 'allow', allowlist: false, hideBlockedReferences: true },
      admin: {
        description:
          'Optional network policy. Blocks take precedence; no automated participation decisions.',
      },
    },
    { name: 'publicContact', type: 'json' },
  ],
}
export const NetworkSigningKeys: CollectionConfig = {
  ...base('network-signing-keys', 'keyId'),
  fields: [
    text('keyId', true),
    text('algorithm', true),
    { name: 'publicKey', type: 'textarea', required: true },
    {
      name: 'state',
      type: 'select',
      required: true,
      defaultValue: 'active',
      options: ['active', 'retiring', 'retired'],
    },
    { name: 'notBefore', type: 'date', required: true },
    { name: 'retiredAt', type: 'date' },
  ],
  indexes: [{ fields: ['keyId'], unique: true }],
}
export const RemoteInstances: CollectionConfig = {
  ...base('remote-instances', 'origin'),
  fields: [
    text('origin', true),
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'unknown',
      options: ['unknown', 'active', 'blocked', 'allowed'],
    },
    { name: 'metadata', type: 'json' },
    { name: 'moderationNote', type: 'textarea' },
    { name: 'lastSeenAt', type: 'date' },
  ],
  indexes: [{ fields: ['origin'], unique: true }],
}
export const RemoteActors: CollectionConfig = {
  ...base('remote-actors', 'canonicalId'),
  fields: [
    {
      name: 'instance',
      type: 'relationship',
      relationTo: 'remote-instances' as never,
      required: true,
    },
    text('canonicalId', true),
    text('handle'),
    { name: 'profile', type: 'json' },
    { name: 'moderationNote', type: 'textarea' },
    { name: 'lastFetchedAt', type: 'date' },
  ],
  indexes: [{ fields: ['canonicalId'], unique: true }],
}
export const RemoteObjects: CollectionConfig = {
  ...base('remote-objects', 'canonicalId'),
  fields: [
    {
      name: 'instance',
      type: 'relationship',
      relationTo: 'remote-instances' as never,
      required: true,
    },
    { name: 'actor', type: 'relationship', relationTo: 'remote-actors' as never },
    text('canonicalId', true),
    text('objectType'),
    { name: 'reference', type: 'json' },
    {
      name: 'visibility',
      type: 'select',
      required: true,
      defaultValue: 'visible',
      options: ['visible', 'hidden', 'removed'],
    },
    { name: 'lastFetchedAt', type: 'date' },
  ],
  indexes: [{ fields: ['canonicalId'], unique: true }],
}
export const NetworkRelationships: CollectionConfig = {
  ...base('network-relationships', 'idempotencyKey'),
  fields: [
    text('localSubjectType', true),
    text('localSubjectId', true),
    {
      name: 'remoteActor',
      type: 'relationship',
      relationTo: 'remote-actors' as never,
      required: true,
    },
    { name: 'kind', type: 'select', required: true, options: ['follow', 'block', 'mute'] },
    {
      name: 'direction',
      type: 'select',
      required: true,
      defaultValue: 'outbound',
      options: ['inbound', 'outbound'],
    },
    {
      name: 'state',
      type: 'select',
      required: true,
      defaultValue: 'pending',
      options: ['pending', 'active', 'rejected', 'ended'],
    },
    text('idempotencyKey', true),
    { name: 'remoteActivityId', type: 'text' },
    { name: 'endedAt', type: 'date' },
  ],
  indexes: [{ fields: ['idempotencyKey'], unique: true }],
}
export const InboundNetworkActivities: CollectionConfig = {
  ...base('inbound-network-activities', 'dedupeKey'),
  fields: [
    text('protocol', true),
    { name: 'remoteActor', type: 'relationship', relationTo: 'remote-actors' as never },
    text('remoteActivityId', true),
    text('dedupeKey', true),
    { name: 'receivedAt', type: 'date', required: true },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'received',
      options: ['received', 'accepted', 'rejected', 'processed'],
    },
    { name: 'envelope', type: 'json', required: true },
  ],
  indexes: [{ fields: ['dedupeKey'], unique: true }],
}
export const OutboundNetworkDeliveries: CollectionConfig = {
  ...base('outbound-network-deliveries', 'idempotencyKey'),
  fields: [
    text('protocol', true),
    {
      name: 'remoteInstance',
      type: 'relationship',
      relationTo: 'remote-instances' as never,
      required: true,
    },
    text('target', true),
    text('idempotencyKey', true),
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'queued',
      options: ['queued', 'sending', 'delivered', 'failed', 'blocked'],
    },
    { name: 'envelope', type: 'json', required: true },
    { name: 'nextAttemptAt', type: 'date' },
  ],
  indexes: [{ fields: ['idempotencyKey'], unique: true }],
}
export const NetworkDeliveryAttempts: CollectionConfig = {
  ...base('network-delivery-attempts', 'idempotencyKey'),
  fields: [
    {
      name: 'delivery',
      type: 'relationship',
      relationTo: 'outbound-network-deliveries' as never,
      required: true,
    },
    text('idempotencyKey', true),
    { name: 'attempt', type: 'number', required: true },
    { name: 'startedAt', type: 'date', required: true },
    { name: 'finishedAt', type: 'date' },
    { name: 'outcome', type: 'json' },
  ],
}
export const NetworkAccessDecisions: CollectionConfig = {
  ...base('network-access-decisions', 'subject'),
  fields: [
    text('subject', true),
    { name: 'subjectType', type: 'select', required: true, options: ['instance', 'actor'] },
    { name: 'decision', type: 'select', required: true, options: ['allow', 'block'] },
    text('reason'),
    { name: 'expiresAt', type: 'date' },
    { name: 'note', type: 'textarea' },
  ],
  indexes: [{ fields: ['subject'], unique: true }],
}
/**
 * RC3-22 (#70): install-to-install trust for Renegade-to-Renegade
 * syndication. A link is established out of band (the operators exchange
 * origin + public key themselves — no directory, no phone-home) and is
 * bound to exactly ONE local site: content received over the link may
 * land only on that site. Private signing keys never enter Payload; the
 * local install signs with its env-held key and stores only the peer's
 * public key here.
 */
export const RenegadePeerLinks: CollectionConfig = {
  ...base('renegade-peer-links', 'peerOrigin'),
  fields: [
    text('name'),
    text('peerOrigin', true),
    {
      name: 'site',
      type: 'relationship',
      relationTo: 'sites' as never,
      required: true,
    },
    { name: 'peerPublicKey', type: 'textarea', required: true },
    {
      // RC4-12 (#70): key rotation. The legacy peerPublicKey above is
      // keyId 'legacy'; these entries add named rotation keys. The
      // receiver accepts active/retiring keys and refuses retired ones.
      name: 'peerPublicKeys',
      type: 'array',
      fields: [
        text('keyId', true),
        { name: 'publicKeyPem', type: 'textarea', required: true },
        {
          name: 'status',
          type: 'select',
          required: true,
          defaultValue: 'active',
          options: ['active', 'retiring', 'retired'],
        },
      ],
    },
    {
      name: 'state',
      type: 'select',
      required: true,
      defaultValue: 'active',
      options: ['active', 'revoked'],
    },
    { name: 'establishedAt', type: 'date' },
    { name: 'revokedAt', type: 'date' },
    { name: 'note', type: 'textarea' },
  ],
  indexes: [{ fields: ['peerOrigin'], unique: true }],
}
/**
 * Content received over a peer link. Received items are references held
 * under the link's site; revoking the link withdraws every item it
 * delivered (state 'withdrawn'), and withdrawn items leave the read path.
 */
export const SyndicatedItems: CollectionConfig = {
  ...base('syndicated-items', 'title'),
  fields: [
    {
      name: 'link',
      type: 'relationship',
      relationTo: 'renegade-peer-links' as never,
      required: true,
    },
    {
      name: 'site',
      type: 'relationship',
      relationTo: 'sites' as never,
      required: true,
    },
    text('sourceItemId', true),
    text('dedupeKey', true),
    {
      name: 'kind',
      type: 'select',
      required: true,
      defaultValue: 'post',
      options: ['post'],
    },
    text('title', true),
    { name: 'body', type: 'textarea', required: true },
    text('sourceUrl'),
    {
      name: 'state',
      type: 'select',
      required: true,
      defaultValue: 'received',
      options: ['received', 'withdrawn'],
    },
    { name: 'receivedAt', type: 'date', required: true },
    // RC4-12 (#70): replay/ordering receipts — last accepted sequence,
    // delivery ids already seen, and the true origin (first via entry).
    { name: 'lastSequence', type: 'number' },
    { name: 'deliveryIds', type: 'json' },
    text('provenanceOrigin'),
  ],
  indexes: [{ fields: ['dedupeKey'], unique: true }],
}
/**
 * RC4-12 (#70): durable Renegade-link outbox. sendSyndication writes a
 * record here before any transport runs; the renegade-delivery task
 * executes it with lock + backoff (3 attempts, then 'failed' terminal)
 * and persists the peer's {accepted, outcome} receipt.
 */
export const RenegadeDeliveries: CollectionConfig = {
  ...base('renegade-deliveries', 'sourceItemId'),
  fields: [
    {
      name: 'link',
      type: 'relationship',
      relationTo: 'renegade-peer-links' as never,
      required: true,
    },
    text('sourceItemId', true),
    {
      name: 'kind',
      type: 'select',
      required: true,
      defaultValue: 'item',
      options: ['item', 'withdraw'],
    },
    { name: 'envelope', type: 'json', required: true },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'queued',
      options: ['queued', 'sending', 'delivered', 'failed'],
    },
    { name: 'attempts', type: 'number', required: true, defaultValue: 0 },
    { name: 'receipt', type: 'json' },
    text('lastError'),
  ],
  indexes: [{ fields: ['link', 'sourceItemId'] }],
}
export const NetworkAuditEvents: CollectionConfig = {
  ...base('network-audit-events', 'action'),
  fields: [
    text('action', true),
    text('subject', true),
    { name: 'actor', type: 'relationship', relationTo: 'users' as never },
    { name: 'details', type: 'json' },
  ],
}
