import {
  operatorSiteCreateAccess,
  operatorSiteReadAccess,
  operatorSiteUpdateAccess,
  preserveRecordRelationshipsAccess,
} from '../modules/operations/operator-grants'
import { assertSeoCanonicalConflictFree } from '../modules/editorial/publishing-pass'
import { canWriteLayoutRevisionHistory } from '../modules/presentation/layout-revision-history'
import { conversionPublicationBlockers } from '../modules/portability/conversion-review-state'
import { APIError } from 'payload'
import { snapshotLayout } from '../modules/presentation/snapshots'
import { themes } from '../modules/presentation/registry'
import { validateLayout, type PageLayout } from '../modules/public/page-builder'
import type { CollectionConfig, Where } from 'payload'

import { retentionFields, seoFields, siteScopeFields, visibilityOptions } from './canonical-shared'
import { searchProjectionHooks } from '../modules/public/search-projection'

const staffOnly = ({ req }: { req: { user?: { role?: string } | null } }) =>
  ['owner', 'administrator', 'staff'].includes(String(req.user?.role))

/** Materialized, portable public PageLayout IR. Anonymous reads can never expose drafts. */
export const PageLayouts: CollectionConfig = {
  slug: 'page-layouts',
  admin: {
    useAsTitle: 'path',
    group: 'Publishing',
    components: { edit: { beforeDocumentControls: ['./modules/admin/LayoutEditorLink'] } },
  },
  access: {
    create: operatorSiteCreateAccess,
    delete: operatorSiteReadAccess,
    read: ({ req }) => {
      if (staffOnly({ req })) return operatorSiteReadAccess({ req })
      const where: Where = {
        and: [
          { status: { equals: 'published' } },
          { visibility: { equals: 'public' } },
          { or: [{ surface: { equals: 'page' } }, { surface: { exists: false } }] },
          // SITE-02 PX-15: mirror canRenderPublic's retention discipline
          // at the access layer too. The public page route re-checks
          // retention per record, but anonymous collection reads (REST /
          // local API without override) must never hand out a trashed,
          // burned, or expiry-held layout's snapshot in the first place —
          // the same exclusion CreatorProjects' public read already uses.
          { retentionMode: { not_in: ['tombstone', 'manual-burn', 'expire-at'] } },
        ],
      }
      return where
    },
    update: preserveRecordRelationshipsAccess('page-layouts', ['site'], operatorSiteUpdateAccess),
  },
  hooks: {
    beforeChange: [
      async ({ data, originalDoc, context, req }) => {
        const merged = { ...originalDoc, ...data }
        const site =
          typeof merged.site === 'string'
            ? merged.site
            : String((merged.site as { id?: unknown } | undefined)?.id ?? '')
        const checked = validateLayout({
          version: Number(merged.layoutVersion ?? 1) as 1,
          id: String(merged.id ?? 'new-layout'),
          siteId: site,
          name: merged.name ? String(merged.name) : undefined,
          path: String(merged.path ?? ''),
          status: merged.status === 'published' ? 'published' : 'draft',
          themeId: String(merged.themeId ?? 'neutral-starter'),
          surface: merged.surface ?? 'page',
          slot: merged.slot ?? 'main',
          templateId: merged.templateId ? String(merged.templateId) : undefined,
          templateVersion:
            typeof merged.templateVersion === 'number' ? merged.templateVersion : undefined,
          templateMode: merged.templateMode ?? undefined,
          isRetired: merged.isRetired === true,
          category: merged.category ? String(merged.category) : undefined,
          blocks: Array.isArray(merged.blocks) ? merged.blocks : [],
          unknownBlocks: Array.isArray(merged.unknownBlocks) ? merged.unknownBlocks : [],
          revision: Number(merged.revision ?? 1),
          publishedRevision:
            typeof merged.publishedRevision === 'number' ? merged.publishedRevision : undefined,
        } as PageLayout)
        const fatal = checked.errors.filter(
          (error) => !error.startsWith('Unavailable component preserved:'),
        )
        if (fatal.length) throw new Error(`Invalid presentation document: ${fatal.join(' ')}`)
        if (req?.payload) {
          await assertSeoCanonicalConflictFree({
            collection: 'page-layouts',
            data: data as Record<string, unknown>,
            originalDoc: originalDoc as Record<string, unknown> | null,
            payload: req.payload as never,
          })
        }
        data.blocks = checked.layout.blocks
        data.unknownBlocks = checked.layout.unknownBlocks
        const publish =
          context.publishPresentation === true ||
          (context.publishPresentation !== false &&
            ((!originalDoc && data.status === 'published') ||
              (data.status === 'published' &&
                data.publishedRevision != null &&
                data.publishedRevision !== originalDoc?.publishedRevision)))
        data.publishedPresentation = originalDoc?.publishedPresentation ?? null
        if (publish) {
          // This hook also runs for the native REST/admin and coordinated
          // releases, not just the custom editor's PATCH route.
          const blockers = conversionPublicationBlockers({ ...originalDoc, ...data })
          if (blockers.length) throw new APIError('Conversion review has unresolved items.', 422)
          const snapshot = snapshotLayout({ ...originalDoc, ...data })
          data.publishedPresentation = snapshot
          data.publishedRevision = snapshot.revision
          data.status = 'published'
        }
        return data
      },
    ],
    afterChange: [
      async ({ doc }) => {
        try {
          const { revalidatePath } = await import('next/cache.js')
          revalidatePath('/', 'layout')
        } catch {
          /* Local API callers have no Next cache; public routes read dynamically. */
        }
        return doc
      },
      ...searchProjectionHooks('page-layouts').afterChange,
    ],
    afterDelete: searchProjectionHooks('page-layouts').afterDelete,
  },
  fields: [
    {
      name: 'publishedPresentation',
      type: 'json',
      admin: {
        readOnly: true,
        description:
          'Complete immutable public presentation; replaced only by explicit publication.',
      },
    },
    ...siteScopeFields(),
    {
      name: 'name',
      type: 'text',
      admin: { description: 'Human-readable title or template/pattern name' },
    },
    { name: 'path', type: 'text', required: true, index: true },
    {
      name: 'themeId',
      type: 'select',
      required: true,
      defaultValue: 'neutral-starter',
      options: Object.values(themes).map(({ id, label }) => ({ label, value: id })),
    },
    {
      name: 'surface',
      type: 'select',
      required: true,
      defaultValue: 'page',
      options: [
        { label: 'Flexible page', value: 'page' },
        { label: 'Global region', value: 'global' },
        { label: 'Page template', value: 'template' },
        { label: 'Reusable pattern', value: 'pattern' },
      ],
    },
    {
      name: 'slot',
      type: 'select',
      required: true,
      defaultValue: 'main',
      options: [
        { label: 'Main content', value: 'main' },
        { label: 'Global header', value: 'header' },
        { label: 'Global footer', value: 'footer' },
        { label: 'Announcement banner', value: 'announcement' },
        { label: 'Call to action', value: 'cta' },
      ],
    },
    {
      name: 'templateId',
      type: 'text',
      admin: { description: 'Source template ID if created from a template' },
    },
    { name: 'templateVersion', type: 'number' },
    {
      name: 'templateMode',
      type: 'select',
      options: [
        { label: 'Inherited', value: 'inherited' },
        { label: 'Explicitly applied', value: 'explicit' },
        { label: 'Detached', value: 'detached' },
      ],
    },
    { name: 'isRetired', type: 'checkbox', defaultValue: false },
    { name: 'category', type: 'text' },
    { name: 'layoutVersion', type: 'number', required: true, defaultValue: 1 },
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
      options: visibilityOptions,
    },
    { name: 'blocks', access: { read: staffOnly }, type: 'json', required: true, defaultValue: [] },
    {
      name: 'unknownBlocks',
      access: { read: staffOnly },
      type: 'json',
      required: true,
      defaultValue: [],
    },
    { name: 'revision', type: 'number', required: true, defaultValue: 1 },
    { name: 'publishedRevision', type: 'number' },
    {
      name: 'revisionHistory',
      access: {
        read: staffOnly,
        create: canWriteLayoutRevisionHistory,
        update: canWriteLayoutRevisionHistory,
      },
      admin: { readOnly: true },
      type: 'json',
      required: true,
      defaultValue: [],
    },
    ...seoFields(),
    ...retentionFields(),
  ],
  indexes: [{ fields: ['site', 'path'], unique: true }],
}
