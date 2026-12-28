import {
  lexicalEditor,
  RelationshipFeature,
  BlocksFeature,
  FixedToolbarFeature,
} from '@payloadcms/richtext-lexical'
import {
  guardEditorialReviewWrite,
  lockEditorialOperation,
} from '../modules/editorial/review-write-guard'
import { guardContentStatusTransition } from '../modules/editorial/content-transition-guard'
import { APIError } from 'payload'
import { sql } from '@payloadcms/db-postgres'
import {
  validateRedirectRuleInput,
  toRedirectInput,
  normalizePath,
} from '../modules/public/redirect-manager'
import { trackPublicModification } from '../modules/public/public-modified'
import { transactionPayload } from '../modules/core/transaction-payload'
import { guardTimelineWrite, timelineAccess } from '../modules/events/timeline'
import {
  guardHierarchyNode,
  guardContentHierarchy,
  protectHierarchyDelete,
} from '../modules/editorial/hierarchy'
import type {
  Access,
  CollectionBeforeChangeHook,
  CollectionBeforeDeleteHook,
  CollectionConfig,
  Field,
} from 'payload'
import { assertEvent } from '../modules/events/contracts'
import {
  assertEditorialPathAvailable,
  assertSeoCanonicalConflictFree,
  deriveEditorialPath,
} from '../modules/editorial/publishing-pass'
import { ensureEditorialCompanion } from '../modules/editorial/persistence'
import { revalidateDiscoveryOutputs } from '../modules/public/revalidation'
import {
  indexingChangesFor,
  indexingChangesForMedia,
  safelyRecordIndexingChange,
} from '../modules/public/indexing'
import { resolveSiteSettings } from '../modules/core/site-settings'
import { portfolioSnapshotFields, readAlbums } from './CreatorProjects'
import { portfolioKinds } from '../modules/creator-studio/portfolio-contract'
import { canDiscoverPublic } from '../modules/public/contracts'
import {
  assignRecordSemanticPath,
  assertRecordSemanticPath,
  recordPublishedPathHistory,
  routeTemplatesForPayloadSite,
} from '../modules/public/semantic-url-service'
import { resolvePublicUrl } from '../modules/public/semantic-url'
import { projectSearchDocument, removeSearchDocument } from '../modules/public/search-projection'
import { updateContentNavigation } from '../modules/public/content-navigation'
import { stockAcquisitionWriteIssue } from '../modules/media/stock-media-contract'

import {
  canonicalSlug,
  enforceSiteTenantBoundary,
  importExportHookFields,
  knowledgeGraphProjectionFields,
  milestoneSixPresentationHookFields,
  moderationStateOptions,
  ownerFields,
  publicRenderHookFields,
  retentionFields,
  seoFields,
  siteScopeFields,
  structuredDataSourceFields,
  visibilityOptions,
} from './canonical-shared'
import {
  checkOperatorSiteAccess,
  operatorSiteCreateAccess,
  operatorSiteReadAccess,
  operatorSiteUpdateAccess,
  operatorRelatedSiteAccess,
  preserveRecordRelationshipsAccess,
  resolveOperatorGrantContext,
} from '../modules/operations/operator-grants'

const staffOnly = ({ req }: { req: { user?: { role?: string } | null } }) =>
  ['owner', 'administrator', 'staff'].includes(String(req.user?.role))

const tenantReadAccess: Access = (args) => {
  const user = args.req?.user
  if (!user || !['owner', 'administrator', 'staff'].includes(String(user.role))) return false
  if (!args.req?.payload) return true
  return operatorSiteReadAccess(args)
}

const tenantCreateAccess: Access = (args) => {
  const user = args.req?.user
  if (!user || !['owner', 'administrator', 'staff'].includes(String(user.role))) return false
  if (!args.req?.payload) return true
  return operatorSiteCreateAccess(args)
}

const tenantUpdateAccess: Access = (args) => {
  const user = args.req?.user
  if (!user || !['owner', 'administrator', 'staff'].includes(String(user.role))) return false
  if (!args.req?.payload) return true
  return operatorSiteUpdateAccess(args)
}

const taxonomyScope = [
  {
    name: 'site',
    type: 'relationship' as const,
    relationTo: 'sites' as const,
    required: true,
    index: true,
  },
  {
    name: 'publication',
    type: 'relationship' as const,
    relationTo: 'publications' as const,
    index: true,
  },
  {
    name: 'scope',
    type: 'select' as const,
    required: true,
    defaultValue: 'publication',
    options: ['site', 'publication'],
  },
]

const enforceTaxonomyTenantBoundary = enforceSiteTenantBoundary([
  {
    field: 'publication',
    collection: 'publications',
    requiredWhen: (data) => data.scope === 'publication',
  },
  { field: 'section', collection: 'sections' },
  { field: 'parent', collection: 'categories' },
])

// RC4-06 WS-2: albums have their own `parent` (the DAM folder
// hierarchy), which points at albums — not categories. Albums use this
// boundary instance so a folder parent is tenant-checked against the
// albums collection instead of failing lookup in categories.
const enforceAlbumTenantBoundary = enforceSiteTenantBoundary([
  {
    field: 'publication',
    collection: 'publications',
    requiredWhen: (data) => data.scope === 'publication',
  },
  { field: 'parent', collection: 'albums' },
])

const editorialLifecycleOptions = [
  'draft',
  'review',
  'approved',
  'scheduled',
  'published',
  'updated',
  'archived',
  'rejected',
  'changes-requested',
  'cancelled',
  'failed',
] as const

const editorialActionOptions = [
  'read',
  'edit',
  'request-review',
  'review',
  'approve',
  'schedule',
  'publish',
] as const

/**
 * BETA GUI-01B Pass 1 — writing-first editor layout.
 *
 * Payload presentation wrappers (collapsible fields and the sidebar position)
 * are presentation-only: every persisted field name, validation rule, hook and
 * access contract from the schema below is preserved unchanged. The layout
 * puts the headline and the Lexical canvas first, keeps identity and
 * publishing essentials in the always-visible sidebar, and moves the
 * remaining configuration into contextual, collapsible settings groups.
 * Any schema field not named here falls back to Advanced, so a future field
 * can never silently disappear from the editor.
 */
const publisherFieldLayout = (fields: Field[]): Field[] => {
  const byName = new Map<string, Field>()
  const unnamed: Field[] = []
  for (const field of fields) {
    if ('name' in field && typeof field.name === 'string') byName.set(field.name, field)
    else unnamed.push(field)
  }
  const take = (name: string): Field | undefined => {
    const field = byName.get(name)
    if (field) byName.delete(name)
    return field
  }
  const takeAll = (names: readonly string[]): Field[] =>
    names.map(take).filter((field): field is Field => Boolean(field))
  const sidebar = (field: Field): Field =>
    ({
      ...field,
      admin: { ...(field.admin ?? {}), position: 'sidebar' },
    }) as Field
  // GUI-04C / fix-list item 2 (Matthew, Nov 9 2026): Site is admin
  // context, not a per-post choice. New posts opened without a site in
  // the URL are aimed at the operator's active site (the
  // renegade-active-site cookie the switcher persists); the server
  // still enforces that the user is authorized for that site, so this
  // prefill can never grant access — a stale or foreign cookie fails
  // validation truthfully instead of saving anywhere unexpected.
  const withSiteDefault = (field: Field): Field => {
    if (!('name' in field)) return field
    const named = field as Field & { defaultValue?: unknown }
    return {
      ...named,
      defaultValue: (({ req }: { req?: { headers?: Headers } }) => {
        const cookie = req?.headers?.get?.('cookie') ?? ''
        const match = cookie.match(/(?:^|;\s*)renegade-active-site=([^;]+)/)
        return match ? decodeURIComponent(match[1]) : undefined
      }) as typeof named.defaultValue,
    } as Field
  }
  // GUI-04H (Matthew, Nov 10 2026 — the settled scope model): Site is
  // the website you are working in, never a question the editor asks.
  // The field keeps its prefill (withSiteDefault) and stays required
  // in the schema; it simply leaves the form. Moving a post between
  // sites is a deliberate admin action elsewhere, not a dropdown.
  const withSiteHidden = (field: Field): Field =>
    ({
      ...field,
      admin: { ...(('admin' in field ? field.admin : undefined) ?? {}), hidden: true },
    }) as Field
  const group = (label: string, names: readonly string[]): Field =>
    ({
      type: 'collapsible',
      label,
      admin: { initCollapsed: true },
      fields: takeAll(names),
    }) as Field

  const layout: Field[] = [
    // Identity and publishing essentials stay visible beside the canvas.
    // Site leads with the active-site prefill (see withSiteDefault): the
    // operator works IN a site; the field remains visible because record
    // ownership must stay explicit, never silently reassigned.
    ...(() => {
      const siteField = take('site')
      return siteField ? [withSiteHidden(withSiteDefault(siteField))] : []
    })(),
    ...takeAll(['contentType', 'status', 'publishAction', 'visibility', 'publishedAt']).map(
      sidebar,
    ),
    // The writing canvas: entry note, headline, subtitle, body, save state.
    ...takeAll(['contentTypeEntry', 'title', 'subtitle', 'body', 'draftAutosave']),
    // Placement (GUI-04H): where this post lives beyond the website
    // itself — an outlet, or a person's space. Collapsed and silent
    // unless already set: a new post asks zero placement questions.
    group('Placement', ['publication', 'space']),
    group('Article details and classification', [
      'summary',
      'excerpt',
      'sections',
      'categories',
      'collections',
      'topics',
      'tags',
      'series',
      'sortOrder',
      'relatedContent',
      'tableOfContents',
      'readingTimeMinutes',
      'correctionNotices',
      'changeNotes',
    ]),
    group('Authors and attribution', ['owner', 'authors']),
    group('Media and featured image', ['heroMedia', 'featured', 'pinned']),
    group('SEO and discovery', [
      'seoTitle',
      'seoDescription',
      'seoCanonicalURL',
      'seoImageAlt',
      'seoKeywords',
      'seoFocusKeyphrase',
      'seoNoIndex',
      'discoveryOverrides',
      'discoveryPanel',
      'seoOverride',
      'socialOverride',
    ]),
    group('URL and page configuration', [
      'slug',
      'pathOverride',
      'canonicalPath',
      'semanticUrlPreview',
      'parentPage',
      'pageTemplate',
    ]),
    group('Publishing and visibility', [
      'requiredEntitlement',
      'commentsPolicy',
      'publicChangeHistoryPolicy',
      'updatedAtEditorial',
    ]),
    group('Advanced settings and technical metadata', [
      'aiContentProposals',
      'relationships',
      'structuredDataMode',
      'structuredDataPrimaryType',
      'structuredDataSourceCollection',
      'structuredDataSourceIdentifier',
      'structuredDataManual',
      'structuredDataVersion',
      'knowledgeGraphProjectionStatus',
      'knowledgeGraphNodeKey',
      'knowledgeGraphProjectionBoundary',
      'importSourceSystem',
      'importSourceIdentifier',
      'importSourceChecksum',
      'exportFormatVersion',
      'exportOwnership',
      'revisionCompatibility',
      'auditMetadata',
      'retentionMode',
      'retentionExpiresAt',
      'retentionHold',
      'removeFromDiscovery',
      'tombstoneLabel',
      'publicModifiedAt',
    ]),
  ]
  // Defensive fallback: unplaced schema fields remain editable under Advanced.
  const remaining = [...byName.values(), ...unnamed]
  if (remaining.length) {
    const advanced = layout[layout.length - 1] as { fields: Field[] }
    advanced.fields.push(...remaining)
  }
  return layout
}

/** Taxonomy is archival identity; refuse deletion while an editorial record still uses it. */
const refuseReferencedTaxonomyDeletion =
  (field: string): CollectionBeforeDeleteHook =>
  async ({ id, req }) => {
    const references = await req.payload.find({
      collection: 'content',
      where: { [field]: { contains: String(id) } },
      depth: 0,
      limit: 1,
      overrideAccess: true,
    } as never)
    if (references.docs.length)
      throw new Error(`This taxonomy term is assigned to content and cannot be deleted.`)
  }

export const MediaAssets: CollectionConfig = {
  slug: 'media-assets',
  admin: { useAsTitle: 'title', group: 'Media' },
  access: {
    create: (args) => (args.data?.originalBlob ? false : tenantCreateAccess(args)),
    delete: tenantReadAccess,
    read: tenantReadAccess,
    update: preserveRecordRelationshipsAccess(
      'media-assets',
      ['site', 'originalBlob', 'storageLocation'],
      tenantUpdateAccess,
    ),
  },
  hooks: {
    beforeChange: [
      ({ operation, data, originalDoc, context }) => {
        const sourcePin = data?.sourceUploadSessionId
        if (
          operation === 'create' &&
          sourcePin &&
          (!/^[0-9a-f-]{36}$/i.test(String(sourcePin)) ||
            context?.canonicalUploadSessionId !== sourcePin)
        )
          throw new APIError('Upload session identity is internal.', 409)
        if (
          operation === 'update' &&
          data &&
          Object.prototype.hasOwnProperty.call(data, 'sourceUploadSessionId') &&
          (sourcePin ?? null) !== (originalDoc?.sourceUploadSessionId ?? null)
        )
          throw new APIError('Upload session identity is immutable.', 409)
        const issue = stockAcquisitionWriteIssue({ operation, data, originalDoc, context })
        if (issue) throw new APIError(issue, 409)
        return data
      },
    ],
    afterChange: [
      async ({ doc, previousDoc, req }) => {
        await revalidateDiscoveryOutputs()
        const expiry =
          typeof doc.rightsExpiresAt === 'string' ? Date.parse(doc.rightsExpiresAt) : NaN
        const previousExpiry =
          typeof previousDoc?.rightsExpiresAt === 'string'
            ? Date.parse(previousDoc.rightsExpiresAt)
            : NaN
        const replacementChanged =
          String(doc.replaceGloballyWith || '') !== String(previousDoc?.replaceGloballyWith || '')
        const newlyExpired =
          Number.isFinite(expiry) &&
          expiry <= Date.now() &&
          (!Number.isFinite(previousExpiry) || previousExpiry > Date.now())
        if (newlyExpired || replacementChanged) {
          const siteId = typeof doc.site === 'string' ? doc.site : doc.site?.id
          if (siteId) {
            const settings = await resolveSiteSettings(req.payload)
            const origin =
              settings.canonicalOriginsBySite[String(siteId)] || settings.canonicalOrigin
            const changes = await indexingChangesForMedia(req.payload, {
              siteId: String(siteId),
              mediaId: String(doc.id),
              origin,
              reason: newlyExpired ? 'media-expiry' : 'media-replacement',
              version: String(doc.updatedAt || doc.rightsExpiresAt),
            })
            for (const change of changes) await safelyRecordIndexingChange(req.payload, change)
          }
        }
        return doc
      },
    ],
    afterDelete: [
      async ({ doc }) => {
        await revalidateDiscoveryOutputs()
        return doc
      },
    ],
  },
  fields: [
    ...ownerFields(),
    {
      name: 'imageEditor',
      type: 'ui',
      admin: {
        components: {
          Field: '@/modules/admin/MediaEditActionField#MediaEditActionField',
        },
      },
    },
    {
      name: 'aiMediaProposals',
      type: 'ui',
      admin: { components: { Field: '@/modules/admin/AiProposalActionField#AiMediaActionField' } },
    },
    { name: 'title', type: 'text', required: true },
    {
      name: 'kind',
      type: 'select',
      required: true,
      options: ['image', 'audio', 'video', 'document', 'cover', 'thumbnail', 'graphic'],
    },
    // Kept for old exports and assets created before MED-00. New assets resolve
    // their bytes through originalBlob; this is never a public URL.
    { name: 'storageLocation', type: 'text', admin: { readOnly: true } },
    { name: 'storageProvider', type: 'text', required: true, defaultValue: 'local' },
    {
      name: 'originalBlob',
      type: 'relationship',
      relationTo: 'media-blobs',
      index: true,
      admin: { readOnly: true },
    },
    {
      name: 'sourceUploadSessionId',
      type: 'text',
      unique: true,
      admin: { hidden: true },
      access: { read: () => false, create: () => false, update: () => false },
    },
    { name: 'originalFilename', type: 'text' },
    { name: 'mimeType', type: 'text' },
    { name: 'sizeBytes', type: 'number', min: 0 },
    { name: 'checksum', type: 'text', admin: { readOnly: true } },
    { name: 'width', type: 'number', min: 0 },
    { name: 'height', type: 'number', min: 0 },
    { name: 'durationSeconds', type: 'number', min: 0 },
    { name: 'audioMetadata', type: 'json', admin: { readOnly: true } },
    // POD-08: server-generated waveform peaks (media/peaks.ts format v1),
    // written only by the media-peaks task; read by the studio players.
    { name: 'waveformPeaks', type: 'json', admin: { readOnly: true } },
    { name: 'videoMetadata', type: 'json', admin: { readOnly: true } },
    { name: 'altText', type: 'text' },
    {
      name: 'focalPoint',
      type: 'group',
      admin: { description: 'Normalized focal point for supported image crops.' },
      fields: [
        { name: 'x', type: 'number', min: 0, max: 1 },
        { name: 'y', type: 'number', min: 0, max: 1 },
      ],
    },
    { name: 'aspectRatio', type: 'number' },
    { name: 'dominantColor', type: 'text' },
    { name: 'colorPalette', type: 'json' },
    { name: 'cropSettings', type: 'json' },
    { name: 'caption', type: 'textarea' },
    // The first three fields are the everyday publisher contract. Rights and
    // release evidence stay available, but do not interrupt ordinary uploads.
    { name: 'description', type: 'textarea' },
    { name: 'creatorCredit', type: 'text' },
    { name: 'credits', type: 'text', admin: { hidden: true } }, // legacy export alias
    { name: 'source', type: 'text' },
    { name: 'copyrightOwner', type: 'text' },
    { name: 'license', type: 'text' },
    {
      name: 'licenseType',
      type: 'select',
      options: ['owned', 'licensed', 'creative-commons', 'public-domain', 'unknown'],
    },
    { name: 'licenseUrl', type: 'text' },
    { name: 'rightsSourceUrl', type: 'text' },
    { name: 'rightsExpiresAt', type: 'date' },
    { name: 'embargoUntil', type: 'date' },
    { name: 'usageRestrictions', type: 'textarea' },
    {
      name: 'consentReference',
      type: 'text',
      admin: { condition: (_, siblingData) => Boolean(siblingData?.governanceEnabled) },
    },
    {
      name: 'modelReleaseReference',
      type: 'text',
      admin: { condition: (_, siblingData) => Boolean(siblingData?.governanceEnabled) },
    },
    {
      name: 'propertyReleaseReference',
      type: 'text',
      admin: { condition: (_, siblingData) => Boolean(siblingData?.governanceEnabled) },
    },
    {
      name: 'governanceEnabled',
      type: 'checkbox',
      defaultValue: false,
      admin: { description: 'Show consent and release evidence for this governed asset.' },
    },
    {
      name: 'customMetadata',
      type: 'json',
      admin: {
        description:
          'Site-approved extension metadata. Values are retained without becoming public fields.',
      },
    },
    {
      name: 'processingState',
      type: 'select',
      required: true,
      defaultValue: 'ready',
      options: ['pending', 'processing', 'ready', 'failed', 'quarantined', 'archived'],
    },
    {
      name: 'publicPolicy',
      type: 'select',
      required: true,
      defaultValue: 'published-use',
      options: ['private', 'published-use', 'site-identity'],
      admin: {
        description: 'Public delivery is derived from this policy and an approved published use.',
      },
    },
    { name: 'tags', type: 'relationship', relationTo: 'tags', hasMany: true },
    { name: 'collections', type: 'relationship', relationTo: 'albums', hasMany: true },
    {
      name: 'variants',
      type: 'array',
      fields: [
        { name: 'label', type: 'text', required: true },
        { name: 'location', type: 'text', required: true },
        { name: 'mimeType', type: 'text' },
      ],
    },
    { name: 'replaceGloballyWith', type: 'relationship', relationTo: 'media-assets' },
    { name: 'originalExportAllowed', type: 'checkbox', defaultValue: true },
    {
      name: 'rightsStatus',
      type: 'select',
      defaultValue: 'approved',
      options: ['pending', 'approved', 'restricted', 'expired'],
    },
    ...retentionFields(),
  ],
}

/** Immutable replacement evidence; an asset identity is never overwritten by bytes. */
export const MediaAssetVersions: CollectionConfig = {
  slug: 'media-asset-versions',
  admin: { useAsTitle: 'versionLabel', group: 'Media', hidden: true },
  access: {
    create: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: () => false,
  },
  fields: [
    ...siteScopeFields(),
    {
      name: 'asset',
      type: 'relationship',
      relationTo: 'media-assets',
      required: true,
      index: true,
    },
    {
      name: 'replacesAsset',
      type: 'relationship',
      relationTo: 'media-assets',
      required: true,
      index: true,
    },
    { name: 'versionLabel', type: 'text', required: true },
    {
      name: 'mode',
      type: 'select',
      required: true,
      options: ['new-asset', 'selected-usages', 'all-usages'],
    },
    { name: 'replacedUsageIds', type: 'json' },
    { name: 'impactCount', type: 'number', required: true, min: 0 },
    { name: 'reason', type: 'textarea' },
  ],
}

/** A durable, staff-only remediation record for a public asset whose governance changed. */
export const MediaGovernanceIncidents: CollectionConfig = {
  slug: 'media-governance-incidents',
  admin: { useAsTitle: 'summary', group: 'Media' },
  access: {
    create: operatorSiteCreateAccess,
    delete: operatorSiteReadAccess,
    read: operatorSiteReadAccess,
    update: operatorSiteUpdateAccess,
  },
  fields: [
    ...siteScopeFields(),
    {
      name: 'asset',
      type: 'relationship',
      relationTo: 'media-assets',
      required: true,
      index: true,
    },
    { name: 'summary', type: 'text', required: true },
    { name: 'reason', type: 'textarea', required: true },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'open',
      options: ['open', 'investigating', 'remediated', 'dismissed'],
    },
    { name: 'affectedUsageIds', type: 'json', required: true, defaultValue: [] },
    { name: 'openedAt', type: 'date', required: true },
    { name: 'resolvedAt', type: 'date' },
    { name: 'resolution', type: 'textarea' },
    { name: 'audit', type: 'json', required: true, defaultValue: [] },
  ],
}

/** Physical, deduplicated bytes. These records are never addressed by public routes. */
export const MediaBlobs: CollectionConfig = {
  slug: 'media-blobs',
  admin: { useAsTitle: 'checksum', group: 'Media', hidden: true },
  access: {
    create: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: () => false,
  },
  fields: [
    ...siteScopeFields(),
    { name: 'checksum', type: 'text', required: true, index: true },
    { name: 'storageKey', type: 'text', required: true, unique: true },
    { name: 'storageProvider', type: 'text', required: true },
    { name: 'mimeType', type: 'text', required: true },
    { name: 'sizeBytes', type: 'number', required: true, min: 0 },
    {
      name: 'state',
      type: 'select',
      required: true,
      defaultValue: 'ready',
      options: ['writing', 'ready', 'failed', 'deleted'],
    },
  ],
  indexes: [{ fields: ['site', 'checksum'], unique: true }],
}

/** Generated representations retain their own object identity and provenance. */
export const MediaVariants: CollectionConfig = {
  slug: 'media-variants',
  admin: { useAsTitle: 'label', group: 'Media' },
  access: {
    create: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: () => false,
  },
  fields: [
    ...siteScopeFields(),
    {
      name: 'asset',
      type: 'relationship',
      relationTo: 'media-assets',
      required: true,
      index: true,
    },
    { name: 'blob', type: 'relationship', relationTo: 'media-blobs', required: true, index: true },
    { name: 'label', type: 'text', required: true },
    {
      name: 'kind',
      type: 'select',
      required: true,
      options: ['thumbnail', 'poster', 'transcode', 'caption', 'social', 'other'],
    },
    { name: 'width', type: 'number', min: 0 },
    { name: 'height', type: 'number', min: 0 },
    { name: 'durationSeconds', type: 'number', min: 0 },
    {
      name: 'processingState',
      type: 'select',
      required: true,
      defaultValue: 'ready',
      options: ['pending', 'processing', 'ready', 'failed'],
    },
    { name: 'format', type: 'text' },
    { name: 'recipeKey', type: 'text' },
    { name: 'recipeVersion', type: 'number', defaultValue: 1 },
    {
      name: 'previousBlob',
      type: 'relationship',
      relationTo: 'media-blobs',
      index: true,
      admin: { description: 'Last known-good output retained for a one-step recipe rollback.' },
    },
    { name: 'crop', type: 'json' },
    { name: 'errorMessage', type: 'text' },
    { name: 'sizeBytes', type: 'number', min: 0 },
    { name: 'lastAccessedAt', type: 'date' },
  ],
}

/** Durable, private upload intent. Bytes live in the storage staging area until finalization. */
export const MediaUploadSessions: CollectionConfig = {
  slug: 'media-upload-sessions',
  admin: { useAsTitle: 'filename', group: 'Media', hidden: true },
  access: {
    create: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: () => false,
  },
  fields: [
    ...siteScopeFields(),
    { name: 'owner', type: 'relationship', relationTo: 'members', required: true, index: true },
    { name: 'filename', type: 'text', required: true },
    { name: 'title', type: 'text', required: true },
    { name: 'altText', type: 'text' },
    { name: 'caption', type: 'textarea' },
    { name: 'expectedSize', type: 'number', required: true, min: 1 },
    { name: 'expectedChecksum', type: 'text' },
    { name: 'chunkSize', type: 'number', required: true, min: 1 },
    { name: 'receivedBytes', type: 'number', required: true, defaultValue: 0, min: 0 },
    { name: 'receivedChunks', type: 'json', required: true, defaultValue: [] },
    { name: 'chunkManifest', type: 'json' },
    { name: 'creatorKey', type: 'text', unique: true, access: { read: () => false } },
    { name: 'creatorTarget', type: 'text', index: true },
    { name: 'reviewStatus', type: 'text', index: true },
    { name: 'creatorDetails', type: 'json', access: { read: () => false } },
    { name: 'stagingClearedAt', type: 'date' },
    {
      name: 'state',
      type: 'select',
      required: true,
      defaultValue: 'open',
      options: ['open', 'finalizing', 'completed', 'cancelled', 'aborted', 'failed', 'expired'],
    },
    { name: 'asset', type: 'relationship', relationTo: 'media-assets' },
    { name: 'expiresAt', type: 'date', required: true, index: true },
    { name: 'failureReason', type: 'text' },
  ],
}

export const Sections: CollectionConfig = {
  slug: 'sections',
  admin: { useAsTitle: 'name', group: 'Taxonomy' },
  access: {
    create: operatorSiteCreateAccess,
    delete: operatorSiteReadAccess,
    read: () => true,
    update: operatorSiteUpdateAccess,
  },
  defaultSort: ['sortOrder', 'id'],
  hooks: {
    beforeChange: [
      guardHierarchyNode('sections'),
      enforceTaxonomyTenantBoundary,
      async ({ data, originalDoc, req }) => {
        if (data && req?.payload) {
          await assertSeoCanonicalConflictFree({
            collection: 'sections',
            data: data as Record<string, unknown>,
            originalDoc: originalDoc as Record<string, unknown> | null,
            payload: req.payload as never,
          })
        }
        return data
      },
    ],
    afterChange: [
      async ({ doc, previousDoc }) => {
        await revalidateDiscoveryOutputs([
          String(previousDoc?.canonicalPath ?? ''),
          String(doc.canonicalPath ?? ''),
        ])
        return doc
      },
    ],
    beforeDelete: [protectHierarchyDelete('sections')],
  },
  fields: [
    ...taxonomyScope,
    { name: 'name', type: 'text', required: true },
    { name: 'slug', type: 'text', required: true, validate: canonicalSlug },
    { name: 'canonicalPath', type: 'text', admin: { readOnly: true } },
    { name: 'description', type: 'textarea' },
    { name: 'sortOrder', type: 'number', defaultValue: 0 },
    ...seoFields(),
  ],
  indexes: [{ fields: ['site', 'publication', 'slug'], unique: true }],
}

export const Categories: CollectionConfig = {
  slug: 'categories',
  admin: { useAsTitle: 'name', group: 'Taxonomy' },
  access: {
    create: operatorSiteCreateAccess,
    delete: operatorSiteReadAccess,
    read: () => true,
    update: operatorSiteUpdateAccess,
  },
  defaultSort: ['sortOrder', 'id'],
  hooks: {
    beforeDelete: [protectHierarchyDelete('categories')],
    beforeChange: [
      guardHierarchyNode('categories'),
      enforceTaxonomyTenantBoundary,
      async ({ data, originalDoc, req }) => {
        if (data && req?.payload) {
          await assertSeoCanonicalConflictFree({
            collection: 'categories',
            data: data as Record<string, unknown>,
            originalDoc: originalDoc as Record<string, unknown> | null,
            payload: req.payload as never,
          })
        }
        return data
      },
    ],
    afterChange: [
      async ({ doc, previousDoc }) => {
        await revalidateDiscoveryOutputs([
          String(previousDoc?.canonicalPath ?? ''),
          String(doc.canonicalPath ?? ''),
        ])
        return doc
      },
    ],
  },
  fields: [
    ...taxonomyScope,
    { name: 'section', type: 'relationship', relationTo: 'sections' },
    { name: 'parent', type: 'relationship', relationTo: 'categories', index: true },
    { name: 'name', type: 'text', required: true },
    { name: 'slug', type: 'text', required: true, validate: canonicalSlug },
    { name: 'canonicalPath', type: 'text', admin: { readOnly: true } },
    { name: 'description', type: 'textarea' },
    { name: 'sortOrder', type: 'number', defaultValue: 0 },
    ...seoFields(),
  ],
  indexes: [{ fields: ['site', 'publication', 'parent', 'slug'], unique: true }],
}

const simpleTaxonomy = (slug: string, label: string, semanticUrl = false): CollectionConfig => ({
  slug,
  admin: { useAsTitle: 'name', group: 'Taxonomy' },
  access: {
    create: operatorSiteCreateAccess,
    delete: operatorSiteReadAccess,
    read: () => true,
    update: operatorSiteUpdateAccess,
  },
  hooks: {
    beforeChange: [
      enforceTaxonomyTenantBoundary,
      ...(semanticUrl
        ? [
            (async ({ data, originalDoc, req, context }) => {
              data = (await assignRecordSemanticPath({
                payload: req.payload,
                collection: slug,
                data: data as Record<string, unknown> | null | undefined,
                originalDoc: originalDoc as Record<string, unknown> | null | undefined,
                allowCanonicalPathChange: context?.semanticRouteChange === true,
              })) as typeof data
              await assertRecordSemanticPath({
                payload: req.payload,
                collection: slug,
                data: data as Record<string, unknown> | null | undefined,
                originalDoc: originalDoc as Record<string, unknown> | null | undefined,
              })
              if (data && req?.payload) {
                await assertSeoCanonicalConflictFree({
                  collection: slug,
                  data: data as Record<string, unknown>,
                  originalDoc: originalDoc as Record<string, unknown> | null,
                  payload: req.payload as never,
                })
              }
              return data
            }) as CollectionBeforeChangeHook,
          ]
        : []),
    ],
    beforeDelete: [refuseReferencedTaxonomyDeletion(slug)],
    ...(semanticUrl
      ? {
          afterChange: [
            async ({ doc, previousDoc, operation, req }) => {
              await recordPublishedPathHistory({
                collection: slug,
                doc: doc as unknown as Record<string, unknown>,
                previousDoc: previousDoc as unknown as Record<string, unknown>,
                operation: operation as 'create' | 'update',
                payload: req.payload,
              })
              await revalidateDiscoveryOutputs([
                String(previousDoc?.canonicalPath ?? ''),
                String(doc.canonicalPath ?? ''),
              ])
              return doc
            },
          ],
        }
      : {}),
  },
  fields: [
    ...taxonomyScope,
    { name: 'name', type: 'text', required: true },
    { name: 'slug', type: 'text', required: true, validate: canonicalSlug },
    { name: 'description', type: 'textarea' },
    ...(semanticUrl
      ? [{ name: 'canonicalPath', type: 'text' as const, admin: { readOnly: true } }]
      : []),
    {
      name: 'sortOrder',
      type: 'number',
      defaultValue: 0,
      admin: { description: `${label} ordering.` },
    },
    ...seoFields(),
  ],
  indexes: [
    { fields: ['site', 'publication', 'slug'], unique: true },
    ...(semanticUrl ? [{ fields: ['site', 'canonicalPath'], unique: true }] : []),
  ],
})

export const Topics = simpleTaxonomy('topics', 'Topic', true)
export const Tags = simpleTaxonomy('tags', 'Tag')
export const Series = simpleTaxonomy('series', 'Series')

export const TaxonomyRedirects: CollectionConfig = {
  slug: 'taxonomy-redirects',
  admin: { useAsTitle: 'fromPath', group: 'Taxonomy' },
  access: {
    create: operatorSiteCreateAccess,
    delete: operatorSiteReadAccess,
    read: () => true,
    update: operatorSiteUpdateAccess,
  },
  fields: [
    { name: 'site', type: 'relationship', relationTo: 'sites', required: true, index: true },
    { name: 'fromPath', type: 'text', required: true, unique: true },
    { name: 'toPath', type: 'text', required: true },
    { name: 'reason', type: 'select', required: true, options: ['rename', 'move'] },
    { name: 'targetCategory', type: 'relationship', relationTo: 'categories' },
  ],
}

/** Public redirects are site-scoped and intentionally separate from taxonomy move history. */
export const PublicRedirects: CollectionConfig = {
  slug: 'public-redirects',
  admin: { useAsTitle: 'fromPath', group: 'Publishing' },
  access: {
    create: operatorSiteCreateAccess,
    delete: operatorSiteReadAccess,
    read: operatorSiteReadAccess,
    update: operatorSiteUpdateAccess,
  },
  hooks: {
    beforeValidate: [
      async ({ data, originalDoc, req }) => {
        const merged = { ...originalDoc, ...data }
        const site = typeof merged.site === 'object' ? merged.site?.id : merged.site
        const transactionID = await req.transactionID
        if (transactionID) {
          const db = req.payload.db as unknown as {
            sessions: Record<string, { db: { execute: (query: unknown) => Promise<unknown> } }>
          }
          await db.sessions[transactionID].db.execute(
            sql`SELECT id FROM sites WHERE id = ${site}::uuid FOR NO KEY UPDATE`,
          )
        }
        const existing = await req.payload.find({
          collection: 'public-redirects',
          where: { site: { equals: site } },
          pagination: false,
          limit: 0,
          depth: 0,
          overrideAccess: true,
          req,
        })
        const validation = validateRedirectRuleInput(
          { ...merged, id: originalDoc?.id },
          existing.docs.map(toRedirectInput),
        )
        if (!validation.valid) throw new APIError(validation.error || 'Invalid redirect.', 400)
        return {
          ...data,
          fromPath: normalizePath(merged.fromPath),
          toPath: normalizePath(merged.toPath),
        }
      },
    ],
  },
  fields: [
    { name: 'site', type: 'relationship', relationTo: 'sites', required: true, index: true },
    { name: 'fromPath', type: 'text', required: true },
    { name: 'toPath', type: 'text', required: true },
    {
      name: 'match',
      type: 'select',
      required: true,
      defaultValue: 'exact',
      options: ['exact', 'prefix', 'regex'],
    },
    {
      name: 'statusCode',
      type: 'select',
      required: true,
      defaultValue: '308',
      options: ['301', '302', '307', '308'],
    },
    { name: 'preserveQuery', type: 'checkbox', defaultValue: true },
    { name: 'enabled', type: 'checkbox', defaultValue: true },
    {
      name: 'hitCount',
      type: 'number',
      required: true,
      defaultValue: 0,
      admin: { readOnly: true },
    },
    { name: 'lastHitAt', type: 'date', admin: { readOnly: true } },
  ],
  indexes: [{ fields: ['site', 'fromPath'], unique: true }],
}

export const Content: CollectionConfig = {
  slug: 'content',
  labels: { singular: 'Post or Page', plural: 'All content' },
  admin: {
    useAsTitle: 'title',
    group: 'Publishing',
    defaultColumns: ['title', 'contentType', 'status', 'canonicalPath', 'updatedAt'],
    description:
      'Posts and Pages share one editorial record. Use the Posts and Pages links for focused work.',
    components: {
      edit: {
        beforeDocumentControls: ['./modules/admin/FocusModeToggle', './modules/admin/SkipToSave'],
      },
    },
  },
  access: {
    create: tenantCreateAccess,
    delete: tenantReadAccess,
    read: tenantReadAccess,
    update: preserveRecordRelationshipsAccess('content', ['site'], tenantUpdateAccess),
  },
  hooks: {
    beforeOperation: [lockEditorialOperation],
    beforeChange: [
      // RC4-01 (audit A01): content carried no tenant-boundary hook, so a
      // record on one site could bind another site's publication, space,
      // taxonomy, media and related records by foreign key alone. The
      // taxonomy collections already enforce this; content now does too.
      enforceSiteTenantBoundary([
        { field: 'publication', collection: 'publications' },
        { field: 'space', collection: 'spaces' },
        { field: 'parentPage', collection: 'content' },
        { field: 'heroMedia', collection: 'media-assets' },
        { field: 'collections', collection: 'albums' },
        { field: 'sections', collection: 'sections' },
        { field: 'categories', collection: 'categories' },
        { field: 'topics', collection: 'topics' },
        { field: 'tags', collection: 'tags' },
        { field: 'series', collection: 'series' },
        { field: 'relatedContent', collection: 'content' },
        { field: 'relationships', collection: 'relationships' },
      ]),
      ({ req, originalDoc, operation, data }) => {
        const guard = req.context?.creatorDraftGuard as
          | { siteId: string; memberId: string; spaceId: string; updatedAt: string }
          | undefined
        if (guard && operation === 'update') {
          const id = (value: unknown) =>
            typeof value === 'object' && value !== null && 'id' in value
              ? String(value.id)
              : String(value ?? '')
          if (
            !originalDoc ||
            originalDoc.status !== 'draft' ||
            id(originalDoc.site) !== guard.siteId ||
            id(originalDoc.owner) !== guard.memberId ||
            id(originalDoc.space) !== guard.spaceId ||
            originalDoc.updatedAt !== guard.updatedAt
          )
            throw new Error('Draft unavailable.')
        }
        return data
      },
      guardEditorialReviewWrite,
      // HARD-06 F6-10: direct writes must follow the status
      // transition table (published -> draft and archived ->
      // published are refused; workflow actions keep their path).
      guardContentStatusTransition,
      guardContentHierarchy,
      trackPublicModification,
    ],
    beforeDelete: [protectHierarchyDelete('content')],
    beforeValidate: [
      async ({ data, originalDoc, req }) => {
        const incoming = (data ?? {}) as Record<string, unknown>
        if (!incoming.site && originalDoc?.site) incoming.site = originalDoc.site
        if (!incoming.site) {
          const cookieHeader =
            (
              req as { headers?: { get?: (k: string) => string | null; cookie?: string } }
            )?.headers?.get?.('cookie') ||
            (req as { headers?: { cookie?: string } })?.headers?.cookie ||
            ''
          const cookieSite =
            typeof cookieHeader === 'string'
              ? cookieHeader
                  .split(';')
                  .map((p) => p.trim())
                  .find((p) => p.startsWith('renegade-active-site='))
                  ?.slice('renegade-active-site='.length)
              : undefined
          if (cookieSite) {
            if (req?.payload && req?.user) {
              const hasAccess = await checkOperatorSiteAccess(req.payload, req.user, cookieSite)
              if (!hasAccess) {
                throw new APIError(
                  'You do not have operator permission on the requested active site.',
                  403,
                )
              }
            }
            incoming.site = cookieSite
          } else if (req?.payload && req?.user) {
            const grant = await resolveOperatorGrantContext(req.payload, req.user, req)
            if (grant.authorizedSiteIds.length === 1) {
              incoming.site = grant.authorizedSiteIds[0]
            }
          }
        }
        const resolved = await deriveEditorialPath({
          data: incoming,
          originalDoc: originalDoc as Record<string, unknown> | null,
          semanticRouteChange: req.context?.semanticRouteChange === true,
          payload: req.payload as never,
        })
        await assertEditorialPathAvailable({
          data: resolved,
          originalDoc: originalDoc as Record<string, unknown> | null,
          payload: req.payload as never,
        })
        await assertSeoCanonicalConflictFree({
          collection: 'content',
          data: resolved,
          originalDoc: originalDoc as Record<string, unknown> | null,
          payload: req.payload as never,
        })
        return resolved
      },
    ],
    afterChange: [
      async ({ doc, previousDoc, operation, req }) => {
        await ensureEditorialCompanion(req.payload, doc as Record<string, unknown>, req)
        await updateContentNavigation(
          req.payload,
          doc as Record<string, unknown>,
          previousDoc as Record<string, unknown> | undefined,
          req,
        )
        await revalidateDiscoveryOutputs([
          typeof previousDoc?.canonicalPath === 'string' ? previousDoc.canonicalPath : null,
          typeof doc?.canonicalPath === 'string' ? doc.canonicalPath : null,
        ])
        const settings = await resolveSiteSettings(req.payload)
        const currentSiteId = typeof doc?.site === 'string' ? doc.site : doc?.site?.id
        const origin =
          (currentSiteId && settings.canonicalOriginsBySite[String(currentSiteId)]) ||
          settings.canonicalOrigin
        const indexingChanges = indexingChangesFor(
          doc as Record<string, unknown>,
          previousDoc as Record<string, unknown> | undefined,
          origin,
        )
        for (const indexingChange of indexingChanges)
          await safelyRecordIndexingChange(transactionPayload(req.payload, req), indexingChange)
        await projectSearchDocument(req.payload, {
          collection: 'content',
          record: doc as Record<string, unknown>,
          req,
        })
        // RC4-12 (#69): queue Create/Update/Delete federation deliveries
        // to active followers on publication status transitions. The
        // network module owns the logic; a federation failure must never
        // fail the content change itself.
        try {
          const { queueContentStatusDelivery } = await import('../modules/network/service')
          await queueContentStatusDelivery(req.payload as never, {
            doc: doc as never,
            previousDoc: previousDoc as never,
          })
        } catch {
          // Deliveries are durable once queued; an unqueued transition
          // is visible in the network audit trail tooling, not here.
        }
        // CSI-04: the `published-content` automation trigger. An
        // active, approved distribution rule naming the article
        // source enqueues a review-gated social draft through the
        // CSI-01 contract; without a rule nothing happens, and a
        // distribution failure never fails the content change.
        try {
          if (doc?.status === 'published' && currentSiteId) {
            const { runPublishedContentTrigger } = await import(
              '../modules/social/distribution-triggers'
            )
            await runPublishedContentTrigger(req.payload as never, {
              siteId: String(currentSiteId),
              sourceId: String(doc.id),
              // Join this change's transaction: the enqueue's
              // eligibility re-read must see the document being
              // published, and the draft commits with it.
              req,
            })
          }
        } catch {
          // Enqueue is idempotent per revision, so a missed firing
          // converges on the next publish or an operator replay.
        }
        if (operation !== 'update') return doc
        const fromPath =
          typeof previousDoc?.canonicalPath === 'string' ? previousDoc.canonicalPath : ''
        const toPath = typeof doc?.canonicalPath === 'string' ? doc.canonicalPath : ''
        const site = typeof doc?.site === 'string' ? doc.site : doc?.site?.id
        // Canonical path (normally derived from a slug) is the durable public URL contract.
        if (
          !site ||
          !fromPath ||
          !toPath ||
          fromPath === toPath ||
          !canDiscoverPublic(previousDoc as unknown as Record<string, unknown>)
        )
          return doc
        const existing = await req.payload.find({
          collection: 'public-redirects',
          where: { and: [{ site: { equals: site } }, { fromPath: { equals: fromPath } }] },
          limit: 1,
          depth: 0,
          overrideAccess: true,
          req,
        } as never)
        // Keep older exact paths direct to the current destination where possible.
        const redirectChain = await req.payload.find({
          collection: 'public-redirects',
          where: {
            and: [
              { site: { equals: site } },
              { toPath: { equals: fromPath } },
              { match: { equals: 'exact' } },
              { enabled: { equals: true } },
            ],
          },
          limit: 500,
          depth: 0,
          overrideAccess: true,
          req,
        } as never)
        await Promise.all(
          (redirectChain.docs as unknown as Array<Record<string, unknown>>).map((rule) =>
            req.payload.update({
              collection: 'public-redirects',
              id: String(rule.id),
              data: { toPath },
              overrideAccess: true,
              req,
            } as never),
          ),
        )
        if (!existing.docs.length)
          await req.payload.create({
            collection: 'public-redirects',
            data: {
              site,
              fromPath,
              toPath,
              match: 'exact',
              statusCode: '308',
              preserveQuery: true,
              enabled: true,
            },
            overrideAccess: true,
            req,
          } as never)
        else {
          const currentTarget = String(
            (existing.docs[0] as unknown as Record<string, unknown>).toPath ?? '',
          )
          if (currentTarget !== toPath)
            throw new Error(
              `Cannot change ${fromPath}: an unrelated redirect already owns that path.`,
            )
        }
        return doc
      },
    ],
    afterDelete: [
      async ({ doc, req }) => {
        // RC4-12 (#69): a deleted public item queues a Delete delivery
        // to active followers (same seam as the status transitions).
        try {
          const { queueContentStatusDelivery } = await import('../modules/network/service')
          await queueContentStatusDelivery(req.payload as never, {
            doc: doc as never,
            previousDoc: doc as never,
            forceAction: 'Delete',
          })
        } catch {
          // Federation delivery failure must not fail the delete.
        }
        await removeSearchDocument(req.payload, 'content', doc as Record<string, unknown>, req)
        await updateContentNavigation(
          req.payload,
          doc as Record<string, unknown>,
          undefined,
          req,
          true,
        )
        await revalidateDiscoveryOutputs()
        return doc
      },
    ],
  },
  fields: publisherFieldLayout([
    ...ownerFields(),
    {
      name: 'requiredEntitlement',
      type: 'json',
      admin: {
        description:
          'Optional site-scoped resource and capability required to read this published page. Restricted pages are excluded from public SEO output.',
      },
      validate: (value: unknown) => {
        if (value == null) return true
        if (typeof value !== 'object' || Array.isArray(value))
          return 'Use a resource and capability object.'
        const policy = value as Record<string, unknown>
        return (
          (typeof policy.resource === 'string' &&
            Boolean(policy.resource.trim()) &&
            typeof policy.capability === 'string' &&
            Boolean(policy.capability.trim())) ||
          'Provide a nonempty resource and capability.'
        )
      },
    },
    {
      name: 'contentType',
      type: 'select',
      required: true,
      options: ['article', 'page', 'book', 'podcast', 'video', 'product', 'event', 'campaign'],
    },
    {
      name: 'contentTypeEntry',
      type: 'ui',
      admin: { components: { Field: '@/modules/admin/ContentTypeEntry#ContentTypeEntry' } },
    },
    {
      name: 'title',
      type: 'text',
      required: true,
      admin: { components: { Field: '@/modules/admin/HeadlineField#HeadlineField' } },
    },
    {
      name: 'slug',
      type: 'text',
      required: true,
      validate: canonicalSlug,
      admin: { description: 'Generated from the title until you choose a different URL slug.' },
    },
    {
      name: 'pathOverride',
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description: 'Keep a manually chosen canonical path instead of deriving it from the slug.',
      },
    },
    { name: 'canonicalPath', type: 'text', required: true, admin: { readOnly: true } },
    {
      name: 'semanticUrlPreview',
      type: 'ui',
      admin: { components: { Field: '@/modules/admin/SemanticURLPreview#SemanticURLPreview' } },
    },
    {
      name: 'parentPage',
      type: 'relationship',
      relationTo: 'content',
      admin: {
        condition: (_, siblingData) => siblingData.contentType === 'page',
        description: 'Optional parent Page. Its path becomes the prefix for this page.',
      },
      filterOptions: { contentType: { equals: 'page' } },
    },
    {
      name: 'pageTemplate',
      type: 'select',
      defaultValue: 'standard',
      options: ['standard', 'landing', 'about', 'contact', 'legal'],
      admin: { condition: (_, siblingData) => siblingData.contentType === 'page' },
    },
    {
      name: 'body',
      type: 'richText',
      editor: lexicalEditor({
        features: ({ defaultFeatures }) => [
          ...defaultFeatures,
          // GUI-04I (Matthew, Nov 10 2026 — "text formatting and links
          // and everything" must be right there): Payload's defaults
          // ship only the select-to-format INLINE toolbar; the
          // always-visible fixed toolbar is opt-in and was never
          // enabled, which is why the writing surface showed no
          // controls at all. Enable it explicitly; the inline
          // toolbar stays for selection formatting.
          FixedToolbarFeature(),
          RelationshipFeature({ enabledCollections: ['media-assets', 'content'] }),
          BlocksFeature({
            blocks: [
              {
                slug: 'editorialCallout',
                labels: { singular: 'Editorial callout', plural: 'Editorial callouts' },
                fields: [
                  { name: 'title', type: 'text' },
                  { name: 'text', type: 'textarea', required: true },
                ],
              },
            ],
          }),
        ],
      }),
      admin: {
        description:
          'Write it like you’d say it. The controls above give you headings, links, lists, and quotes.',
      },
    },
    {
      name: 'draftAutosave',
      type: 'ui',
      admin: { components: { Field: '@/modules/admin/DraftAutosave#DraftAutosave' } },
    },
    { name: 'summary', type: 'textarea' },
    {
      name: 'visibility',
      type: 'select',
      required: true,
      defaultValue: 'public',
      options: visibilityOptions,
      admin: { description: 'Only public content is served to anonymous visitors and discovery.' },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'draft',
      options: [
        'draft',
        'review',
        'approved',
        'scheduled',
        'published',
        'updated',
        'archived',
        'rejected',
      ],
    },
    {
      // UXF-032: one-click Publish in the sidebar, adjacent to Status.
      // A ui field only — it writes the same `status` field through the
      // native form (see PublishAction); the select above is untouched.
      name: 'publishAction',
      type: 'ui',
      admin: {
        position: 'sidebar',
        components: { Field: '@/modules/admin/PublishAction#PublishAction' },
      },
    },
    { name: 'publishedAt', type: 'date' },
    { name: 'updatedAtEditorial', type: 'date' },
    { name: 'publicModifiedAt', type: 'date', admin: { readOnly: true, hidden: true } },
    { name: 'subtitle', type: 'text' },
    { name: 'excerpt', type: 'textarea' },
    {
      name: 'authors',
      type: 'array',
      fields: [
        { name: 'author', type: 'relationship', relationTo: 'authors', required: true },
        { name: 'displayOrder', type: 'number', required: true, defaultValue: 0 },
        { name: 'role', type: 'text' },
      ],
    },
    { name: 'sections', type: 'relationship', relationTo: 'sections', hasMany: true },
    { name: 'categories', type: 'relationship', relationTo: 'categories', hasMany: true },
    {
      name: 'collections',
      type: 'relationship',
      relationTo: 'albums',
      hasMany: true,
      admin: { description: 'Ordered membership in editorial or media collections.' },
    },
    {
      name: 'sortOrder',
      type: 'number',
      defaultValue: 0,
      admin: { description: 'Stable order within hierarchy listings; ties use the record ID.' },
    },
    { name: 'topics', type: 'relationship', relationTo: 'topics', hasMany: true },
    { name: 'tags', type: 'relationship', relationTo: 'tags', hasMany: true },
    { name: 'series', type: 'relationship', relationTo: 'series', hasMany: true },
    { name: 'heroMedia', type: 'relationship', relationTo: 'media-assets' },
    { name: 'featured', type: 'checkbox', defaultValue: false },
    { name: 'pinned', type: 'checkbox', defaultValue: false },
    { name: 'readingTimeMinutes', type: 'number', min: 0 },
    { name: 'tableOfContents', type: 'json' },
    {
      name: 'relatedContent',
      type: 'relationship',
      relationTo: 'content',
      hasMany: true,
    },
    {
      name: 'correctionNotices',
      type: 'array',
      fields: [
        { name: 'label', type: 'text', required: true },
        { name: 'detail', type: 'textarea', required: true },
        { name: 'issuedAt', type: 'date', required: true },
      ],
    },
    {
      name: 'changeNotes',
      type: 'array',
      fields: [
        { name: 'summary', type: 'textarea', required: true },
        { name: 'issuedAt', type: 'date', required: true },
      ],
    },
    ...seoFields(),
    {
      name: 'discoveryPanel',
      type: 'ui',
      admin: { components: { Field: '@/modules/admin/DiscoveryPanel#DiscoveryPanel' } },
    },
    {
      name: 'aiContentProposals',
      type: 'ui',
      admin: {
        components: { Field: '@/modules/admin/AiProposalActionField#AiContentActionField' },
      },
    },
    { name: 'relationships', type: 'relationship', relationTo: 'relationships', hasMany: true },
    { name: 'seoOverride', type: 'json' },
    { name: 'socialOverride', type: 'json' },
    ...structuredDataSourceFields(),
    ...knowledgeGraphProjectionFields(),
    ...importExportHookFields(),
    {
      name: 'commentsPolicy',
      type: 'select',
      required: true,
      defaultValue: 'open',
      options: ['open', 'members', 'closed'],
    },
    { name: 'revisionCompatibility', type: 'json' },
    { name: 'auditMetadata', type: 'json' },
    {
      name: 'publicChangeHistoryPolicy',
      type: 'select',
      required: true,
      defaultValue: 'summary',
      options: ['hidden', 'summary', 'full'],
    },
    ...retentionFields(),
  ]),
  indexes: [
    { fields: ['publication', 'slug'], unique: true },
    { fields: ['site', 'canonicalPath'] },
  ],
}

export const ArticleFamilyContent: CollectionConfig = {
  slug: 'article-family-content',
  admin: { useAsTitle: 'articleKey', group: 'Publishing' },
  access: operatorRelatedSiteAccess('content.site', 'content'),
  fields: [
    {
      name: 'content',
      type: 'relationship',
      relationTo: 'content',
      required: true,
      unique: true,
      index: true,
    },
    {
      name: 'articleKey',
      type: 'text',
      required: true,
      unique: true,
      index: true,
      admin: { readOnly: true },
    },
    {
      name: 'lifecycle',
      type: 'select',
      required: true,
      defaultValue: 'draft',
      options: [...editorialLifecycleOptions],
    },
    { name: 'document', type: 'json', required: true },
    { name: 'documentHash', type: 'text', required: true },
    { name: 'plainTextProjection', type: 'textarea', required: true },
    { name: 'currentRevisionSequence', type: 'number', required: true, defaultValue: 1 },
    { name: 'currentRevision', type: 'relationship', relationTo: 'revision-records' as never },
    {
      name: 'latestPublishedRevision',
      type: 'relationship',
      relationTo: 'revision-records' as never,
    },
    { name: 'firstPublishedAt', type: 'date' },
    { name: 'lastPreviewedAt', type: 'date' },
    {
      name: 'previewModes',
      type: 'select',
      hasMany: true,
      defaultValue: ['desktop', 'mobile'],
      options: ['desktop', 'mobile'],
    },
    {
      name: 'permissions',
      type: 'array',
      fields: [
        { name: 'user', type: 'relationship', relationTo: 'users', required: true },
        {
          name: 'actions',
          type: 'select',
          hasMany: true,
          required: true,
          options: [...editorialActionOptions],
        },
        { name: 'grantedAt', type: 'date', required: true },
        { name: 'expiresAt', type: 'date' },
      ],
    },
    {
      name: 'sourceReferences',
      type: 'array',
      fields: [
        { name: 'sourceReferenceId', type: 'text', required: true },
        { name: 'source', type: 'relationship', relationTo: 'sources', required: true },
        { name: 'locator', type: 'text' },
        { name: 'bibliographyKey', type: 'text', required: true },
        {
          name: 'publicVisibility',
          type: 'select',
          required: true,
          defaultValue: 'public',
          options: ['public', 'staff'],
        },
      ],
    },
    {
      name: 'citations',
      type: 'array',
      fields: [
        { name: 'citationId', type: 'text', required: true },
        { name: 'sourceReferenceId', type: 'text', required: true },
        { name: 'nodeKey', type: 'text', required: true },
        { name: 'offsetStart', type: 'number', required: true },
        { name: 'offsetEnd', type: 'number', required: true },
        { name: 'ordinal', type: 'number', required: true },
        { name: 'passageChecksum', type: 'text' },
      ],
    },
    {
      name: 'citationAttachments',
      type: 'array',
      fields: [
        { name: 'citationId', type: 'text', required: true },
        { name: 'media', type: 'relationship', relationTo: 'media-assets', required: true },
        {
          name: 'role',
          type: 'select',
          required: true,
          options: ['excerpt', 'scan', 'transcript', 'supporting-document'],
        },
        { name: 'checksum', type: 'text', required: true },
      ],
    },
    { name: 'bibliography', type: 'json' },
    { name: 'workflowAudit', type: 'json', required: true, defaultValue: [] },
    { name: 'acceptedMutationKeys', type: 'json', required: true, defaultValue: [] },
    { name: 'revisionComparison', type: 'json' },
    { name: 'promotionProvenance', type: 'json' },
    { name: 'qualityGateSnapshot', type: 'json' },
    { name: 'qualityWaiver', type: 'json' },
    { name: 'reviewDecisions', type: 'json', required: true, defaultValue: [] },
  ],
}

export const MarkdownConversionReports: CollectionConfig = {
  slug: 'markdown-conversion-reports',
  admin: { useAsTitle: 'sourceChecksum', group: 'Publishing' },
  access: operatorRelatedSiteAccess('article.content.site', 'article-family-content'),
  fields: [
    {
      name: 'article',
      type: 'relationship',
      relationTo: 'article-family-content' as never,
      index: true,
    },
    { name: 'sourceChecksum', type: 'text', required: true, index: true },
    { name: 'targetDocumentHash', type: 'text' },
    { name: 'formatVersion', type: 'number', required: true, defaultValue: 1 },
    {
      name: 'status',
      type: 'select',
      required: true,
      options: ['accepted', 'accepted-with-warnings', 'rejected'],
    },
    { name: 'fidelityBoundary', type: 'json', required: true },
    { name: 'warnings', type: 'json', required: true, defaultValue: [] },
    { name: 'unsupportedConstructs', type: 'json', required: true, defaultValue: [] },
    { name: 'createdBy', type: 'relationship', relationTo: 'users' },
  ],
}

export const RevisionRecords: CollectionConfig = {
  slug: 'revision-records',
  admin: { useAsTitle: 'sequence', group: 'Publishing' },
  // Revision records are append-only evidence. Restoration creates a new record
  // linked to the retained historical revision rather than mutating history.
  access: {
    ...operatorRelatedSiteAccess('article.content.site', 'article-family-content'),
    create: () => false,
    delete: () => false,
    update: () => false,
  },
  fields: [
    {
      name: 'article',
      type: 'relationship',
      relationTo: 'article-family-content' as never,
      required: true,
      index: true,
    },
    {
      name: 'parentRevision',
      type: 'relationship',
      relationTo: 'revision-records' as never,
      index: true,
    },
    {
      name: 'restoredFromRevision',
      type: 'relationship',
      relationTo: 'revision-records' as never,
    },
    { name: 'sequence', type: 'number', required: true },
    { name: 'document', type: 'json', required: true },
    { name: 'documentHash', type: 'text', required: true },
    { name: 'integrityHash', type: 'text', required: true },
    {
      name: 'reason',
      type: 'select',
      required: true,
      options: ['created', 'edited', 'reviewed', 'published', 'restored', 'imported'],
    },
    { name: 'immutable', type: 'checkbox', required: true, defaultValue: true },
    { name: 'createdBy', type: 'relationship', relationTo: 'users' },
  ],
  indexes: [{ fields: ['article', 'sequence'], unique: true }],
}

export const PreviewTokens: CollectionConfig = {
  slug: 'preview-tokens',
  admin: { useAsTitle: 'tokenHash', group: 'Publishing' },
  access: operatorRelatedSiteAccess('article.content.site', 'article-family-content'),
  fields: [
    {
      name: 'article',
      type: 'relationship',
      relationTo: 'article-family-content' as never,
      required: true,
      index: true,
    },
    { name: 'revision', type: 'relationship', relationTo: 'revision-records' as never },
    { name: 'tokenHash', type: 'text', required: true, unique: true, index: true },
    {
      name: 'scope',
      type: 'select',
      required: true,
      defaultValue: 'article-preview',
      options: ['article-preview'],
    },
    { name: 'expiresAt', type: 'date', required: true },
    { name: 'revokedAt', type: 'date' },
    { name: 'createdBy', type: 'relationship', relationTo: 'users' },
  ],
}

export const ScheduledPublishJobs: CollectionConfig = {
  slug: 'scheduled-publish-jobs',
  admin: { useAsTitle: 'idempotencyKey', group: 'Publishing' },
  access: {
    ...operatorRelatedSiteAccess('article.content.site', 'article-family-content'),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    {
      name: 'article',
      type: 'relationship',
      relationTo: 'article-family-content' as never,
      required: true,
      index: true,
    },
    {
      name: 'job',
      type: 'relationship',
      relationTo: 'payload-jobs',
      index: true,
    },
    {
      name: 'revision',
      type: 'relationship',
      relationTo: 'revision-records' as never,
      required: true,
      index: true,
    },
    { name: 'scheduledFor', type: 'date', required: true, index: true },
    { name: 'timeZone', type: 'text', required: true },
    { name: 'idempotencyKey', type: 'text', required: true, unique: true, index: true },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'pending-contract',
      options: ['pending-contract', 'queued', 'processing', 'completed', 'cancelled', 'failed'],
    },
    { name: 'leaseOwner', type: 'text' },
    { name: 'leaseExpiresAt', type: 'date' },
    { name: 'retryCount', type: 'number', required: true, defaultValue: 0 },
    { name: 'maxRetries', type: 'number', required: true, defaultValue: 3 },
    { name: 'lastError', type: 'textarea' },
    { name: 'createdBy', type: 'relationship', relationTo: 'users' },
  ],
}

export const Events: CollectionConfig = {
  slug: 'events',
  admin: { useAsTitle: 'title', group: 'Calendar' },
  access: {
    create: operatorSiteCreateAccess,
    delete: operatorSiteReadAccess,
    read: () => true,
    update: operatorSiteUpdateAccess,
  },
  hooks: {
    beforeValidate: [
      async ({ data, originalDoc, req, context }) => {
        if (data) assertEvent(data as Parameters<typeof assertEvent>[0])
        data = (await assignRecordSemanticPath({
          payload: req.payload,
          collection: 'events',
          data: data as Record<string, unknown> | null | undefined,
          originalDoc: originalDoc as Record<string, unknown> | null | undefined,
          allowCanonicalPathChange: context?.semanticRouteChange === true,
        })) as typeof data
        await assertRecordSemanticPath({
          payload: req.payload,
          collection: 'events',
          data: data as Record<string, unknown> | null | undefined,
          originalDoc: originalDoc as Record<string, unknown> | null | undefined,
        })
        return data
      },
    ],
    afterChange: [
      async ({ doc, previousDoc, operation, req }) => {
        await recordPublishedPathHistory({
          collection: 'events',
          doc: doc as unknown as Record<string, unknown>,
          previousDoc: previousDoc as unknown as Record<string, unknown>,
          operation: operation as 'create' | 'update',
          payload: req.payload,
        })
        return doc
      },
    ],
  },
  fields: [
    ...ownerFields(),
    {
      name: 'requiredEntitlement',
      type: 'json',
      admin: {
        description:
          'Optional site-scoped resource and capability required for this published page.',
      },
    },
    { name: 'title', type: 'text', required: true },
    { name: 'slug', type: 'text', required: true, validate: canonicalSlug },
    {
      name: 'canonicalPath',
      type: 'text',
      required: true,
      unique: true,
      admin: { readOnly: true },
    },
    { name: 'summary', type: 'textarea' },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'draft',
      options: ['draft', 'scheduled', 'published', 'cancelled', 'archived'],
    },
    { name: 'allDay', type: 'checkbox', defaultValue: false },
    { name: 'startsAt', type: 'date', required: true },
    { name: 'endsAt', type: 'date' },
    {
      name: 'timeZone',
      type: 'text',
      required: true,
      defaultValue: 'UTC',
      admin: { description: 'IANA timezone for the event start and end values.' },
    },
    {
      name: 'visibility',
      type: 'select',
      required: true,
      defaultValue: 'public',
      options: visibilityOptions,
    },
    { name: 'venueName', type: 'text' },
    { name: 'venueRegion', type: 'text' },
    { name: 'venueAddress', type: 'textarea' },
    {
      name: 'attendanceMode',
      type: 'select',
      required: true,
      defaultValue: 'in-person',
      options: ['in-person', 'virtual', 'hybrid'],
    },
    {
      name: 'onlineUrl',
      type: 'text',
      admin: { description: 'Meeting or livestream URL; required for virtual events.' },
    },
    { name: 'organizerName', type: 'text' },
    { name: 'organizerUrl', type: 'text' },
    { name: 'capacity', type: 'number', min: 1 },
    {
      name: 'registrationUrl',
      type: 'text',
      admin: {
        description: 'External registration only; ticketing and payments are not part of Events.',
      },
    },
    {
      name: 'recurrence',
      type: 'json',
      admin: {
        description:
          'Optional daily, weekly, or monthly series. Expansion is limited to 250 occurrences / 366 days.',
      },
    },
    {
      name: 'recurrenceOverrides',
      type: 'json',
      admin: {
        description:
          'Edit one occurrence by its original ISO start instant; edit the series by changing this event. Cancelled overrides suppress only that occurrence.',
      },
    },
    { name: 'categories', type: 'relationship', relationTo: 'categories', hasMany: true },
    {
      name: 'relatedContent',
      type: 'relationship',
      relationTo: ['content', 'events'],
      hasMany: true,
    },
    { name: 'heroMedia', type: 'relationship', relationTo: 'media-assets' },
    { name: 'calendarEntry', type: 'relationship', relationTo: 'calendar-entries', index: true },
    { name: 'audience', type: 'json' },
    ...seoFields(),
    ...structuredDataSourceFields(),
    ...knowledgeGraphProjectionFields(),
    ...importExportHookFields(),
    ...publicRenderHookFields('event'),
    ...milestoneSixPresentationHookFields(),
    ...retentionFields(),
  ],
  indexes: [
    { fields: ['publication', 'slug'], unique: true },
    { fields: ['site', 'canonicalPath'], unique: true },
  ],
}

export const Timelines: CollectionConfig = {
  slug: 'timelines',
  admin: { useAsTitle: 'title', group: 'Calendar' },
  access: {
    create: staffOnly,
    delete: timelineAccess(false),
    read: timelineAccess(false),
    update: timelineAccess(false),
  },
  hooks: {
    beforeChange: [guardTimelineWrite(false)],
    beforeValidate: [
      async ({ data, originalDoc, req, context }) => {
        data = (await assignRecordSemanticPath({
          payload: req.payload,
          collection: 'timelines',
          data: data as Record<string, unknown> | null | undefined,
          originalDoc: originalDoc as Record<string, unknown> | null | undefined,
          allowCanonicalPathChange: context?.semanticRouteChange === true,
        })) as typeof data
        await assertRecordSemanticPath({
          payload: req.payload,
          collection: 'timelines',
          data: data as Record<string, unknown> | null | undefined,
          originalDoc: originalDoc as Record<string, unknown> | null | undefined,
        })
        return data
      },
    ],
    afterChange: [
      async ({ doc, previousDoc, operation, req }) => {
        await recordPublishedPathHistory({
          collection: 'timelines',
          doc: doc as unknown as Record<string, unknown>,
          previousDoc: previousDoc as unknown as Record<string, unknown>,
          operation: operation as 'create' | 'update',
          payload: req.payload,
        })
        return doc
      },
    ],
  },
  fields: [
    ...ownerFields(),
    { name: 'title', type: 'text', required: true },
    { name: 'slug', type: 'text', required: true, validate: canonicalSlug },
    { name: 'canonicalPath', type: 'text', admin: { readOnly: true } },
    { name: 'summary', type: 'textarea' },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'draft',
      options: ['draft', 'published', 'archived'],
    },
    {
      name: 'visibility',
      type: 'select',
      required: true,
      defaultValue: 'public',
      options: visibilityOptions,
    },
    {
      name: 'orderingMode',
      type: 'select',
      required: true,
      defaultValue: 'chronological',
      options: ['chronological', 'manual'],
    },
    { name: 'heroMedia', type: 'relationship', relationTo: 'media-assets' },
    {
      name: 'postgresQueryScope',
      type: 'json',
      admin: {
        description:
          'Canonical timeline query boundary. PostgreSQL remains the source of truth before any optional graph projection.',
      },
    },
    ...seoFields(),
    ...structuredDataSourceFields(),
    ...knowledgeGraphProjectionFields(),
    ...importExportHookFields(),
    ...publicRenderHookFields('timeline'),
    ...milestoneSixPresentationHookFields(),
    ...retentionFields(),
  ],
  indexes: [
    { fields: ['publication', 'slug'], unique: true },
    { fields: ['site', 'canonicalPath'], unique: true },
  ],
}

export const TimelineMemberships: CollectionConfig = {
  slug: 'timeline-memberships',
  admin: { useAsTitle: 'membershipKey', group: 'Calendar' },
  access: {
    create: staffOnly,
    delete: timelineAccess(true),
    read: timelineAccess(true),
    update: timelineAccess(true),
  },
  hooks: {
    beforeChange: [guardTimelineWrite(true)],
    beforeValidate: [
      ({ data }) => {
        if (data?.timeline && data?.event) {
          const timeline = typeof data.timeline === 'string' ? data.timeline : data.timeline.id
          const event = typeof data.event === 'string' ? data.event : data.event.id
          data.membershipKey = `${timeline}:${event}`
        }
        return data
      },
    ],
    afterChange: [
      async ({ doc, req }) => {
        const relationId = (value: unknown) =>
          typeof value === 'string'
            ? value
            : value && typeof value === 'object' && 'id' in value
              ? String((value as { id: unknown }).id)
              : ''
        const timelineId = relationId(doc.timeline)
        if (!timelineId) return doc
        const timeline = (await req.payload.findByID({
          collection: 'timelines',
          id: timelineId,
          depth: 0,
          overrideAccess: true,
        } as never)) as unknown as Record<string, unknown>
        const templates = await routeTemplatesForPayloadSite(req.payload, relationId(timeline.site))
        const template = templates.timeline ?? '/events/{eventSlug}/{slug}'
        if (!template.includes('{eventSlug}')) return doc
        const memberships = await req.payload.find({
          collection: 'timeline-memberships',
          where: { timeline: { equals: timelineId } },
          limit: 3,
          depth: 1,
          overrideAccess: true,
        } as never)
        const eventSlugs = (memberships.docs as unknown as Array<Record<string, unknown>>)
          .map((membership) => {
            const event = membership.event as Record<string, unknown> | string | undefined
            return typeof event === 'object' && event && canDiscoverPublic(event)
              ? String(event.slug ?? '')
              : ''
          })
          .filter(Boolean)
        if (eventSlugs.length !== 1) return doc
        const canonicalPath = resolvePublicUrl(
          { kind: 'timeline', eventSlug: eventSlugs[0]!, slug: String(timeline.slug) },
          templates,
        )
        await req.payload.update({
          collection: 'timelines',
          id: timelineId,
          data: { canonicalPath },
          context: { semanticRouteChange: true },
          overrideAccess: true,
        } as never)
        return doc
      },
    ],
  },
  fields: [
    {
      name: 'timeline',
      type: 'relationship',
      relationTo: 'timelines',
      required: true,
      index: true,
    },
    {
      name: 'event',
      type: 'relationship',
      relationTo: 'events',
      required: true,
      index: true,
    },
    {
      name: 'membershipKey',
      type: 'text',
      required: true,
      unique: true,
      index: true,
      admin: { readOnly: true },
    },
    { name: 'displayTitle', type: 'text' },
    { name: 'displaySummary', type: 'textarea' },
    { name: 'eraLabel', type: 'text' },
    { name: 'position', type: 'number', defaultValue: 0 },
    { name: 'displayStartsAt', type: 'date' },
    { name: 'displayEndsAt', type: 'date' },
    { name: 'renderVariant', type: 'text' },
  ],
}

export const Sources: CollectionConfig = {
  slug: 'sources',
  admin: { useAsTitle: 'title', group: 'Publishing' },
  access: {
    create: operatorSiteCreateAccess,
    delete: operatorSiteReadAccess,
    read: operatorSiteReadAccess,
    update: operatorSiteUpdateAccess,
  },
  fields: [
    ...siteScopeFields(),
    { name: 'title', type: 'text', required: true },
    { name: 'publisher', type: 'text' },
    { name: 'authors', type: 'json' },
    { name: 'url', type: 'text', required: true, unique: true },
    { name: 'publishedAt', type: 'date' },
    { name: 'accessedAt', type: 'date' },
    {
      name: 'sourceType',
      type: 'select',
      required: true,
      options: ['article', 'book', 'report', 'dataset', 'interview', 'website', 'other'],
    },
    { name: 'excerpt', type: 'textarea' },
    { name: 'quoteMetadata', type: 'json' },
    {
      name: 'archiveMetadata',
      type: 'json',
      admin: { description: 'Placeholder for future archive capture.' },
    },
    { name: 'credibilityNotes', type: 'textarea', access: { read: staffOnly } },
    { name: 'editorialNotes', type: 'textarea', access: { read: staffOnly } },
    { name: 'reuseNotes', type: 'textarea' },
  ],
}

export const Albums: CollectionConfig = {
  slug: 'albums',
  labels: { singular: 'Collection', plural: 'Collections' },
  admin: {
    useAsTitle: 'title',
    group: 'Publishing',
    description: 'Collections group published content and media under a category.',
  },
  defaultSort: ['sortOrder', 'id'],
  access: {
    create: operatorSiteCreateAccess,
    delete: operatorSiteReadAccess,
    read: readAlbums,
    update: operatorSiteUpdateAccess,
  },
  hooks: {
    beforeChange: [guardHierarchyNode('albums'), enforceAlbumTenantBoundary],
    beforeDelete: [protectHierarchyDelete('albums')],
    beforeValidate: [
      async ({ data, originalDoc, req, context }) => {
        data = (await assignRecordSemanticPath({
          payload: req.payload,
          collection: 'albums',
          data: data as Record<string, unknown> | null | undefined,
          originalDoc: originalDoc as Record<string, unknown> | null | undefined,
          allowCanonicalPathChange: context?.semanticRouteChange === true,
        })) as typeof data
        await assertRecordSemanticPath({
          payload: req.payload,
          collection: 'albums',
          data: data as Record<string, unknown> | null | undefined,
          originalDoc: originalDoc as Record<string, unknown> | null | undefined,
        })
        return data
      },
    ],
    afterChange: [
      async ({ doc, previousDoc, operation, req }) => {
        await recordPublishedPathHistory({
          collection: 'albums',
          doc: doc as unknown as Record<string, unknown>,
          previousDoc: previousDoc as unknown as Record<string, unknown>,
          operation: operation as 'create' | 'update',
          payload: req.payload,
        })
        return doc
      },
    ],
  },
  fields: [
    ...ownerFields(),
    { name: 'category', type: 'relationship', relationTo: 'categories', index: true },
    // RC4-06 WS-2: DAM folder hierarchy. An album with a parent is a
    // subfolder of that album; null keeps the long-standing flat
    // behaviour. Same-site + cycle rules live in the folder service
    // (src/modules/media/folders.ts), not in collection hooks.
    { name: 'parent', type: 'relationship', relationTo: 'albums', index: true },
    { name: 'sortOrder', type: 'number', defaultValue: 0 },
    { name: 'kind', type: 'select', required: true, options: ['album', ...portfolioKinds] },
    { name: 'title', type: 'text', required: true },
    { name: 'slug', type: 'text', required: true, validate: canonicalSlug },
    { name: 'canonicalPath', type: 'text', required: true },
    { name: 'description', type: 'textarea' },
    { name: 'cover', type: 'relationship', relationTo: 'media-assets' },
    {
      name: 'visibility',
      type: 'select',
      required: true,
      defaultValue: 'public',
      options: visibilityOptions,
    },
    {
      name: 'items',
      type: 'array',
      fields: [
        { name: 'media', type: 'relationship', relationTo: 'media-assets', required: true },
        { name: 'displayOrder', type: 'number', required: true, defaultValue: 0 },
        { name: 'caption', type: 'textarea' },
        { name: 'altText', type: 'text' },
        { name: 'credits', type: 'text' },
        { name: 'license', type: 'text' },
      ],
    },
    {
      name: 'originalDownloadPolicy',
      type: 'select',
      required: true,
      defaultValue: 'allowed',
      options: ['allowed', 'members', 'disallowed'],
    },
    {
      name: 'exifPolicy',
      type: 'select',
      required: true,
      defaultValue: 'strip',
      options: ['strip', 'private', 'display'],
    },
    {
      name: 'commentsPolicy',
      type: 'select',
      required: true,
      defaultValue: 'open',
      options: ['open', 'members', 'closed'],
    },
    {
      name: 'moderationState',
      type: 'select',
      required: true,
      defaultValue: 'clear',
      options: moderationStateOptions,
    },
    { name: 'exportRequestedAt', type: 'date' },
    ...portfolioSnapshotFields(),
    ...retentionFields(),
  ],
  indexes: [
    { fields: ['publication', 'slug'], unique: true },
    { fields: ['site', 'canonicalPath'], unique: true },
  ],
}

export const MediaUsages: CollectionConfig = {
  slug: 'media-usages',
  admin: { useAsTitle: 'usageKey', group: 'Media' },
  access: {
    create: operatorSiteCreateAccess,
    delete: operatorSiteReadAccess,
    read: operatorSiteReadAccess,
    update: operatorSiteUpdateAccess,
  },
  fields: [
    { name: 'site', type: 'relationship', relationTo: 'sites', required: true, index: true },
    {
      name: 'media',
      type: 'relationship',
      relationTo: 'media-assets',
      required: true,
      index: true,
    },
    {
      name: 'usedBy',
      type: 'relationship',
      relationTo: [
        'content',
        'albums',
        'discussions',
        'discussion-posts',
        'events',
        'timelines',
        'email-messages',
        'page-layouts',
        'graphic-documents',
        'media-edit-projects',
        'podcast-episodes',
        'videos',
        'social-network-variants',
        // A member profile is a governed use too. Its usage starts private and
        // requires the same explicit approval as every other public use.
        'profiles',
      ] as never,
      required: true,
      index: true,
    },
    { name: 'usageKey', type: 'text', required: true, unique: true, index: true },
    { name: 'targetType', type: 'text', required: true, defaultValue: 'content' },
    { name: 'targetId', type: 'text', required: true },
    { name: 'targetRevision', type: 'text' },
    { name: 'field', type: 'text' },
    { name: 'slot', type: 'text' },
    { name: 'publication', type: 'relationship', relationTo: 'publications', index: true },
    { name: 'channel', type: 'text' },
    {
      name: 'lifecycle',
      type: 'select',
      required: true,
      defaultValue: 'draft',
      options: ['draft', 'scheduled', 'public'],
    },
    { name: 'lastReconciledAt', type: 'date' },
    {
      name: 'purpose',
      type: 'select',
      required: true,
      options: [
        'hero',
        'inline',
        'cover',
        'attachment',
        'avatar',
        'thumbnail',
        'newsletter',
        'layout',
        'theme',
        'seo',
        'podcast',
        'video',
        'distribution',
      ],
    },
    { name: 'approvedForPublic', type: 'checkbox', defaultValue: false },
    { name: 'replaceGlobally', type: 'checkbox', defaultValue: false },
  ],
}
