import type { CollectionBeforeChangeHook, Field } from 'payload'

export const visibilityOptions = ['public', 'unlisted', 'members', 'friends', 'private']

export const publicationStatusOptions = ['draft', 'active', 'suspended', 'archived']

export const moderationStateOptions = ['clear', 'review', 'restricted', 'removed']

export const canonicalSlug = (value: unknown): true | string => {
  if (typeof value !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) {
    return 'Use lowercase letters, numbers, and single hyphens.'
  }

  return true
}

export const communityHandle = (value: unknown): true | string => {
  if (typeof value !== 'string' || !/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(value)) {
    return 'Use lowercase letters, numbers, hyphens, or underscores.'
  }

  return true
}

export const capabilityFields = (): Field[] => [
  {
    name: 'capabilities',
    type: 'array',
    fields: [
      { name: 'key', type: 'text', required: true },
      {
        name: 'status',
        type: 'select',
        required: true,
        defaultValue: 'enabled',
        options: ['enabled', 'disabled'],
      },
    ],
  },
  { name: 'quotaPolicy', type: 'json', admin: { description: 'Reserved for quota enforcement.' } },
]

export const retentionFields = (): Field[] => [
  {
    name: 'retentionMode',
    type: 'select',
    required: true,
    defaultValue: 'permanent',
    options: ['permanent', 'expire-at', 'manual-burn', 'archive', 'tombstone'],
  },
  { name: 'retentionExpiresAt', type: 'date' },
  {
    name: 'retentionHold',
    type: 'select',
    required: true,
    defaultValue: 'none',
    options: ['none', 'legal', 'moderation'],
  },
  {
    name: 'removeFromDiscovery',
    type: 'checkbox',
    defaultValue: false,
    admin: {
      description: 'Removes expired or burned records from routes, search, feeds, and sitemaps.',
    },
  },
  {
    name: 'tombstoneLabel',
    type: 'text',
    admin: { condition: (_, data) => data.retentionMode === 'tombstone' },
  },
]

export const seoFields = (): Field[] => [
  {
    name: 'seoTitle',
    type: 'text',
    admin: { description: 'Leave blank to use the resolved title from this content.' },
  },
  {
    name: 'seoDescription',
    type: 'textarea',
    admin: { description: 'Leave blank to use the resolved summary or Site Settings description.' },
  },
  {
    name: 'seoCanonicalURL',
    type: 'text',
    admin: { description: 'Leave blank to use this content’s resolved canonical path.' },
  },
  {
    name: 'seoImageAlt',
    type: 'text',
    admin: { description: 'Leave blank to use the selected media’s resolved alt text.' },
  },
  {
    name: 'seoKeywords',
    type: 'json',
    admin: {
      description:
        'Editorial aid only — not emitted as a meta tag and not used as a ranking signal.',
    },
  },
  {
    name: 'seoFocusKeyphrase',
    type: 'text',
    admin: {
      description:
        'Editorial aid only — not emitted as a meta tag and not used as a ranking signal.',
    },
  },
  { name: 'seoNoIndex', type: 'checkbox', defaultValue: false },
  {
    name: 'discoveryOverrides',
    type: 'json',
    admin: {
      description:
        'Optional advanced discovery overrides: socialTitle, socialDescription, socialImage, locale, alternates, follow. Ordinary titles, summaries and hero media are inherited automatically.',
    },
  },
]

export const structuredDataSourceFields = (): Field[] => [
  {
    name: 'structuredDataMode',
    type: 'select',
    required: true,
    defaultValue: 'none',
    options: ['none', 'manual', 'inherit-source', 'event-derived', 'timeline-derived'],
  },
  { name: 'structuredDataPrimaryType', type: 'text' },
  {
    name: 'structuredDataSourceCollection',
    type: 'select',
    options: ['content', 'events', 'timelines', 'sources', 'calendar-entries'],
  },
  { name: 'structuredDataSourceIdentifier', type: 'text' },
  { name: 'structuredDataManual', type: 'json' },
  { name: 'structuredDataVersion', type: 'number', min: 1, defaultValue: 1 },
]

export const knowledgeGraphProjectionFields = (): Field[] => [
  {
    name: 'knowledgeGraphProjectionStatus',
    type: 'select',
    required: true,
    defaultValue: 'disabled',
    options: ['disabled', 'pending', 'projected', 'failed'],
  },
  { name: 'knowledgeGraphNodeKey', type: 'text' },
  {
    name: 'knowledgeGraphProjectionBoundary',
    type: 'json',
    admin: {
      description:
        'Optional Neo4j / knowledge-graph projection contract. PostgreSQL remains canonical.',
    },
  },
]

export const importExportHookFields = (): Field[] => [
  { name: 'importSourceSystem', type: 'text' },
  { name: 'importSourceIdentifier', type: 'text' },
  { name: 'importSourceChecksum', type: 'text' },
  { name: 'exportFormatVersion', type: 'number', min: 1, defaultValue: 1 },
  { name: 'exportOwnership', type: 'json' },
]

export const publicRenderHookFields = (kind: 'event' | 'timeline'): Field[] => [
  {
    name: 'publicRenderStrategy',
    type: 'select',
    required: true,
    defaultValue: 'default',
    options:
      kind === 'event'
        ? ['default', 'event-page', 'event-card-list']
        : ['default', 'timeline-page'],
  },
  { name: 'publicRenderVariant', type: 'text' },
  { name: 'publicRenderContext', type: 'json' },
]

export const milestoneSixPresentationHookFields = (): Field[] => [
  { name: 'eventCardVariant', type: 'text' },
  { name: 'eventListVariant', type: 'text' },
  { name: 'timelineEmbedVariant', type: 'text' },
  { name: 'timelineBlockVariant', type: 'text' },
]

export function isDiscoverable(record: Record<string, unknown>, now = new Date()): boolean {
  if (record.deletedAt || record.retentionMode === 'tombstone') return false
  if (record.retentionHold && record.retentionHold !== 'none') return true
  if (record.retentionMode === 'expire-at' && record.retentionExpiresAt) {
    return new Date(String(record.retentionExpiresAt)) > now
  }

  return record.retentionMode !== 'manual-burn'
}

export const siteScopeFields = (): Field[] => [
  { name: 'site', type: 'relationship', relationTo: 'sites', required: true, index: true },
  {
    name: 'publication',
    type: 'relationship',
    relationTo: 'publications',
    index: true,
    // GUI-04H (Matthew, Nov 10 2026): plain words, said where the
    // question is asked. A publication is an outlet; most posts are
    // simply the website's own.
    label: 'Publication (outlet)',
    admin: {
      description: 'The outlet this runs in. Leave empty — most posts are just the website’s own.',
    },
  },
  {
    name: 'space',
    type: 'relationship',
    relationTo: 'spaces',
    index: true,
    label: 'Community space (optional)',
    admin: {
      description:
        'A member’s own space — their page and their posts. Most posts don’t need one; a person’s own posts live in their space automatically.',
    },
  },
]

type TenantRelation = {
  /** Field whose related record must belong to the document's site. */
  field: string
  collection: string
  /** Require the relation when the supplied predicate is true. */
  requiredWhen?: (data: Record<string, unknown>) => boolean
}

const relationID = (value: unknown): string | undefined => {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object') {
    if ('id' in value) return String(value.id)
    if ('value' in value) return String(value.value)
  }
  return undefined
}

/**
 * Enforces the site as the tenant boundary for canonical relationships.
 * Payload's relationship fields are database foreign keys, but a foreign key
 * alone cannot prevent a record in site A from pointing at one in site B.
 */
export const enforceSiteTenantBoundary =
  (relations: TenantRelation[]): CollectionBeforeChangeHook =>
  async ({ data, originalDoc, req }) => {
    if (req.context?.skipTenantBoundary) return data
    const next = (data ?? {}) as Record<string, unknown>
    const previous = (originalDoc ?? {}) as Record<string, unknown>
    const merged = { ...previous, ...next }
    const siteID = relationID(merged.site)
    if (!siteID) throw new Error('A canonical record must belong to a site.')

    for (const relation of relations) {
      const rawValue = merged[relation.field]
      const relationIDs = (Array.isArray(rawValue) ? rawValue : [rawValue])
        .map(relationID)
        .filter((id): id is string => Boolean(id))
      if (!relationIDs.length) {
        if (relation.requiredWhen?.(merged))
          throw new Error(`${relation.field} is required for this canonical scope.`)
        continue
      }

      for (const relationIDValue of relationIDs) {
        const related = (await req.payload.findByID({
          collection: relation.collection as never,
          id: relationIDValue,
          depth: 0,
          overrideAccess: true,
          // CSI-05F: the lookup must run inside the caller's
          // transaction — a relation created earlier in the same
          // transaction (e.g. a migration writer's find-or-created
          // tag) is otherwise invisible and the check fails with a
          // spurious Not Found. Without a transaction this is the
          // caller's own req, unchanged.
          req,
        })) as Record<string, unknown>
        const relatedSiteID = relationID(related.site)
        if (!relatedSiteID || relatedSiteID !== siteID) {
          throw new Error(`${relation.field} must belong to the same site as this record.`)
        }
      }
    }

    return data
  }

export const ownerFields = (): Field[] => [
  ...siteScopeFields(),
  { name: 'owner', type: 'relationship', relationTo: 'members', index: true },
]
