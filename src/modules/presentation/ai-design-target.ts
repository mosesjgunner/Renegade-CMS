import type { Payload } from 'payload'
import { relationId } from '../ai/connections'
import { isLayoutTrashed } from './composition'
import { validateAiDesignSection, type AiDesignSectionKind } from './ai-design-plan'
import type { LayoutBlock } from '../public/page-builder'

export type SiteDesignTask = 'site.design-draft' | 'site.improve-section'
export const isSiteDesignTask = (task: string): task is SiteDesignTask =>
  task === 'site.design-draft' || task === 'site.improve-section'

export type SiteDesignInput = { brief?: unknown; blockId?: unknown }
type Doc = Record<string, unknown> & { id: string }

export async function loadSiteDesignTarget(
  payload: Payload,
  task: SiteDesignTask,
  id: string,
  input: SiteDesignInput | undefined,
  expectedSiteId: string | undefined,
) {
  const brief = input?.brief
  if (typeof brief !== 'string' || !brief.trim() || brief.length > 4000)
    throw new Error('Enter a design brief or requested change of up to 4000 characters.')
  if (!expectedSiteId) throw new Error('Choose a site.')
  // Do not read the layout record from a foreign site even for a rejected request.
  const result = await payload.find({
    collection: 'page-layouts',
    where: { and: [{ id: { equals: id } }, { site: { equals: expectedSiteId } }] },
    depth: 0,
    limit: 1,
    overrideAccess: true,
  })
  const doc = result.docs[0] as unknown as Doc | undefined
  if (!doc || relationId(doc.site) !== expectedSiteId)
    throw new Error('Layout unavailable on this site.')
  if (
    doc.isRetired ||
    isLayoutTrashed(doc) ||
    (doc.surface && doc.surface !== 'page') ||
    (doc.slot && doc.slot !== 'main')
  )
    throw new Error('Choose an editable main page layout.')
  const revision = Number(doc.revision)
  if (!Number.isSafeInteger(revision) || revision < 1)
    throw new Error('Layout revision unavailable.')
  const blocks = Array.isArray(doc.blocks) ? (doc.blocks as LayoutBlock[]) : []
  const base = {
    collection: 'page-layouts' as const,
    task,
    doc,
    siteId: expectedSiteId,
    publicationId: null,
    updatedAt: String(doc.updatedAt),
    dependencyVersion: String(revision),
  }
  if (task === 'site.design-draft') {
    if (
      doc.path !== '/' ||
      doc.status !== 'draft' ||
      doc.publishedRevision ||
      blocks.length ||
      (Array.isArray(doc.unknownBlocks) && doc.unknownBlocks.length)
    )
      throw new Error('Start a site design from a blank unpublished home page.')
    return {
      ...base,
      original: { brief, revision },
      context: { designBrief: brief },
    }
  }
  const blockId = input?.blockId
  if (typeof blockId !== 'string' || !blockId || blockId.length > 200)
    throw new Error('Choose a supported section.')
  const block = blocks.find((candidate) => candidate.id === blockId)
  const kindByComponent: Record<string, AiDesignSectionKind> = {
    'publisher.hero': 'hero',
    'publisher.rich-content': 'story',
    'publisher.cta': 'call-to-action',
  }
  const kind = block ? kindByComponent[block.component] : undefined
  if (!block || !kind || block.componentVersion !== 1)
    throw new Error('Choose a supported text section in the current draft.')
  const section = validateAiDesignSection({
    kind,
    heading: block.props.title,
    body: block.props.body,
  })
  return {
    ...base,
    original: { brief, blockId, revision, section },
    context: { designBrief: brief, designSection: section },
  }
}
