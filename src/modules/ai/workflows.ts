import type { Payload } from 'payload'
import { extractPlainText } from '../editorial/presentation'
import type { AiContext, AiTaskKey } from './contracts'
import { relationId } from './connections'
import {
  isSiteDesignTask,
  loadSiteDesignTarget,
  type SiteDesignInput,
} from '../presentation/ai-design-target'

export const AI_WORKFLOW_TASKS = [
  'editor.improve-selection',
  'intelligence.metadata-seo',
  'intelligence.taxonomy',
  'intelligence.related-links',
  'media.alt-text',
  'distribution.copy-variants',
  'site.design-draft',
  'site.improve-section',
] as const satisfies readonly AiTaskKey[]
export type AiWorkflowTask = (typeof AI_WORKFLOW_TASKS)[number]
type Doc = Record<string, unknown> & { id: string }

const relationIds = (value: unknown): string[] =>
  Array.isArray(value) ? value.map((item) => relationId(item)).filter(Boolean) : []

/**
 * RC4-08 (#59): the allowed ID sets a taxonomy / related-links proposal may
 * reference. They are recomputed from the database on every load — at
 * proposal time (they become the prompt's sources) and again at apply
 * time, where membership is enforced. A model can therefore only ever
 * apply IDs that exist on this site right now; anything else fails the
 * apply instead of writing a dangling or cross-site reference.
 */
export type AiWorkflowAllowedSets = {
  taxonomy?: { categories: string[]; topics: string[]; tags: string[] }
  relatedCandidates?: string[]
}

function exactTextNodeCount(value: unknown, selection: string): number {
  if (!value || typeof value !== 'object') return 0
  if (Array.isArray(value))
    return value.reduce((n, item) => n + exactTextNodeCount(item, selection), 0)
  const node = value as Record<string, unknown>
  return (
    (node.type === 'text' && node.text === selection ? 1 : 0) +
    Object.values(node).reduce<number>((n, item) => n + exactTextNodeCount(item, selection), 0)
  )
}

function replaceExactTextNode(value: unknown, selection: string, replacement: string): unknown {
  if (Array.isArray(value))
    return value.map((item) => replaceExactTextNode(item, selection, replacement))
  if (!value || typeof value !== 'object') return value
  const node = value as Record<string, unknown>
  return Object.fromEntries(
    Object.entries(node).map(([key, item]) => [
      key,
      key === 'text' && node.type === 'text' && item === selection
        ? replacement
        : replaceExactTextNode(item, selection, replacement),
    ]),
  )
}

export type AiWorkflowTarget = {
  task: AiWorkflowTask
  collection: 'content' | 'media-assets' | 'social-network-variants' | 'page-layouts'
  doc: Doc
  siteId: string
  publicationId: string | null
  original: unknown
  context: AiContext
  updatedAt: string
  dependencyVersion?: string
  allowedSets?: AiWorkflowAllowedSets
}

export async function loadAiWorkflowTarget(
  payload: Payload,
  task: AiWorkflowTask,
  id: string,
  selection?: string,
  expectedSiteId?: string,
  designInput?: SiteDesignInput,
): Promise<AiWorkflowTarget> {
  if (isSiteDesignTask(task))
    return loadSiteDesignTarget(payload, task, id, designInput, expectedSiteId)
  if (
    task === 'editor.improve-selection' ||
    task === 'intelligence.metadata-seo' ||
    task === 'intelligence.taxonomy' ||
    task === 'intelligence.related-links'
  ) {
    const doc = (await payload.findByID({
      collection: 'content',
      id,
      depth: 0,
      overrideAccess: true,
    })) as unknown as Doc
    if (expectedSiteId && relationId(doc.site) !== expectedSiteId)
      throw new Error('Target belongs to another site.')
    if (!['article', 'page'].includes(String(doc.contentType)))
      throw new Error('Choose an article or page.')
    if (['published', 'scheduled', 'updated'].includes(String(doc.status)))
      throw new Error('Create a draft revision before requesting AI changes to published work.')
    const companions = await payload.find({
      collection: 'article-family-content',
      where: { content: { equals: id } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    const revisionId =
      relationId((companions.docs[0] as unknown as Doc | undefined)?.currentRevision) || undefined
    const siteId = relationId(doc.site)
    const publicationId = relationId(doc.publication) || null
    const bodyText = extractPlainText(doc.body).slice(0, 18_000)
    if (task === 'editor.improve-selection') {
      if (!selection || selection.length > 8_000 || exactTextNodeCount(doc.body, selection) !== 1)
        throw new Error('Select one complete text node in the current draft.')
      return {
        task,
        collection: 'content',
        doc,
        siteId,
        publicationId,
        original: selection,
        updatedAt: String(doc.updatedAt),
        context: {
          articleId: id,
          revisionId,
          selection,
          article: bodyText,
        },
      }
    }
    if (task === 'intelligence.taxonomy') {
      const vocabularies = ['categories', 'topics', 'tags'] as const
      const allowedSets: AiWorkflowAllowedSets = {
        taxonomy: { categories: [], topics: [], tags: [] },
      }
      const sources: NonNullable<AiContext['sources']>[number][] = []
      for (const vocabulary of vocabularies) {
        const terms = await payload.find({
          collection: vocabulary as never,
          where: { site: { equals: siteId } },
          limit: 200,
          depth: 0,
          overrideAccess: true,
        })
        for (const term of terms.docs as unknown as Doc[]) {
          const prefix =
            vocabulary === 'categories' ? 'category' : vocabulary === 'topics' ? 'topic' : 'tag'
          allowedSets.taxonomy![vocabulary].push(String(term.id))
          sources.push({
            id: `${prefix}:${String(term.id)}`,
            text: `${prefix} term: ${String(term.name ?? term.title ?? term.id)}`,
            visibility: 'public',
            status: 'published',
          })
        }
      }
      return {
        task,
        collection: 'content',
        doc,
        siteId,
        publicationId,
        original: {
          categories: relationIds(doc.categories),
          topics: relationIds(doc.topics),
          tags: relationIds(doc.tags),
        },
        updatedAt: String(doc.updatedAt),
        allowedSets,
        context: {
          articleId: id,
          revisionId,
          article: `TITLE: ${String(doc.title)}\nSUMMARY: ${String(doc.summary ?? '')}\nBODY: ${bodyText}`,
          sources,
        },
      }
    }
    if (task === 'intelligence.related-links') {
      const candidates = await payload.find({
        collection: 'content',
        where: {
          and: [
            { site: { equals: siteId } },
            { status: { equals: 'published' } },
            { visibility: { equals: 'public' } },
            { id: { not_equals: id } },
          ],
        },
        sort: '-updatedAt',
        limit: 50,
        depth: 0,
        overrideAccess: true,
      })
      const candidateDocs = candidates.docs as unknown as Doc[]
      return {
        task,
        collection: 'content',
        doc,
        siteId,
        publicationId,
        original: { related: relationIds(doc.relatedContent) },
        updatedAt: String(doc.updatedAt),
        allowedSets: { relatedCandidates: candidateDocs.map((item) => String(item.id)) },
        context: {
          articleId: id,
          revisionId,
          article: `TITLE: ${String(doc.title)}\nSUMMARY: ${String(doc.summary ?? '')}\nBODY: ${bodyText}`,
          sources: candidateDocs.map((item) => ({
            id: String(item.id),
            text: `${String(item.title ?? item.id)} — ${String(item.summary ?? item.excerpt ?? '')}`,
            visibility: 'public' as const,
            status: 'published' as const,
          })),
        },
      }
    }
    return {
      task,
      collection: 'content',
      doc,
      siteId,
      publicationId,
      original: {
        title: doc.seoTitle ?? doc.title,
        description: doc.seoDescription ?? doc.summary ?? doc.excerpt ?? '',
      },
      updatedAt: String(doc.updatedAt),
      context: {
        articleId: id,
        revisionId,
        article: `TITLE: ${String(doc.title)}\nSUMMARY: ${String(doc.summary ?? '')}\nBODY: ${bodyText}`,
      },
    }
  }
  if (task === 'media.alt-text') {
    const doc = (await payload.findByID({
      collection: 'media-assets',
      id,
      depth: 0,
      overrideAccess: true,
    })) as unknown as Doc
    if (expectedSiteId && relationId(doc.site) !== expectedSiteId)
      throw new Error('Target belongs to another site.')
    if (!['image', 'cover', 'thumbnail', 'graphic'].includes(String(doc.kind)))
      throw new Error('Alt text suggestions require an image asset.')
    return {
      task,
      collection: 'media-assets',
      doc,
      siteId: relationId(doc.site),
      publicationId: relationId(doc.publication) || null,
      original: {
        altText: String(doc.altText ?? ''),
        caption: String(doc.caption ?? ''),
        description: String(doc.description ?? ''),
      },
      updatedAt: String(doc.updatedAt),
      context: {
        articleId: id,
        article: `IMAGE METADATA ONLY (no image pixels were inspected):\nTITLE: ${String(doc.title ?? '')}\nCAPTION: ${String(doc.caption ?? '')}\nDESCRIPTION: ${String(doc.description ?? '')}`,
      },
    }
  }
  const doc = (await payload.findByID({
    collection: 'social-network-variants' as never,
    id,
    depth: 0,
    overrideAccess: true,
  })) as Doc
  if (doc.status !== 'draft')
    throw new Error('Only draft distribution variants can receive AI copy.')
  const draft = (await payload.findByID({
    collection: 'social-drafts' as never,
    id: relationId(doc.draft),
    depth: 0,
    overrideAccess: true,
  })) as Doc
  if (expectedSiteId && relationId(draft.site) !== expectedSiteId)
    throw new Error('Target belongs to another site.')
  if (draft.status !== 'draft') throw new Error('The distribution draft must be in draft state.')
  const siteId = relationId(draft.site)
  let source = ''
  let sourceVersion = ''
  if (draft.sourceContent) {
    const content = (await payload.findByID({
      collection: 'content',
      id: relationId(draft.sourceContent),
      depth: 0,
      overrideAccess: true,
    })) as unknown as Doc
    if (
      relationId(content.site) !== siteId ||
      content.status !== 'published' ||
      content.visibility !== 'public'
    )
      throw new Error('Distribution source must be public, published content from this site.')
    sourceVersion = `${content.id}:${String(content.updatedAt)}`
    source = `SOURCE TITLE: ${String(content.title)}\nSOURCE SUMMARY: ${String(content.summary ?? content.excerpt ?? '')}`
  }
  return {
    task,
    collection: 'social-network-variants',
    dependencyVersion: JSON.stringify([draft.id, draft.updatedAt, sourceVersion]),
    doc,
    siteId,
    publicationId: relationId(draft.publication) || null,
    original: { text: String(doc.text ?? '') },
    updatedAt: String(doc.updatedAt),
    context: {
      articleId: relationId(draft.sourceContent) || undefined,
      article: `DISTRIBUTION DRAFT: ${String(draft.title)}\nCURRENT COPY: ${String(doc.text ?? '')}\n${source}`,
    },
  }
}

export function aiWorkflowUpdate(
  target: AiWorkflowTarget,
  output: unknown,
  variantIndex = 0,
): Record<string, unknown> {
  if (isSiteDesignTask(target.task))
    throw new Error('Use the native layout review and draft save workflow.')
  if (target.task === 'editor.improve-selection') {
    if (
      typeof output !== 'string' ||
      !output.trim() ||
      exactTextNodeCount(target.doc.body, String(target.original)) !== 1
    )
      throw new Error('Writer proposal no longer matches the draft.')
    return { body: replaceExactTextNode(target.doc.body, String(target.original), output.trim()) }
  }
  if (target.task === 'intelligence.metadata-seo') {
    const value = output as { title: string; description: string }
    if (!value?.title || !value?.description) throw new Error('SEO proposal is incomplete.')
    return { seoTitle: value.title, seoDescription: value.description }
  }
  if (target.task === 'intelligence.taxonomy') {
    // RC4-08 (#59): membership in the site's own vocabulary, recomputed at
    // load (i.e. again at apply time), is enforced here. The model saw the
    // terms as prefixed source IDs (category:<id>); both forms are accepted
    // on input, only bare IDs from the allowed set are ever written.
    const value = output as { categories?: string[]; topics?: string[]; tags?: string[] }
    const allowed = target.allowedSets?.taxonomy
    if (!allowed) throw new Error('Taxonomy vocabulary is unavailable.')
    const pick = (ids: string[] | undefined, prefix: string, set: string[]) =>
      (ids ?? []).map((raw) => {
        const id = raw.startsWith(`${prefix}:`) ? raw.slice(prefix.length + 1) : raw
        if (!set.includes(id))
          throw new Error('Taxonomy proposal references a term outside this site.')
        return id
      })
    return {
      categories: pick(value?.categories, 'category', allowed.categories),
      topics: pick(value?.topics, 'topic', allowed.topics),
      tags: pick(value?.tags, 'tag', allowed.tags),
    }
  }
  if (target.task === 'intelligence.related-links') {
    // RC4-08 (#59): only same-site, currently published, public content —
    // the candidate set is recomputed at apply time, so a candidate that
    // was unpublished or moved since the proposal fails the apply.
    const value = output as { related?: string[] }
    const allowed = target.allowedSets?.relatedCandidates ?? []
    const related = (value?.related ?? []).map((id) => {
      if (!allowed.includes(id))
        throw new Error('Related-links proposal references content outside this site.')
      return id
    })
    return { relatedContent: related }
  }
  if (target.task === 'media.alt-text') {
    const value = output as { altText: string; caption?: string; description?: string }
    if (!value?.altText) throw new Error('Alt text proposal is incomplete.')
    return {
      altText: value.altText,
      ...(value.caption !== undefined ? { caption: value.caption } : {}),
      ...(value.description !== undefined ? { description: value.description } : {}),
    }
  }
  const value = output as { variants: string[] }
  if (!Number.isInteger(variantIndex) || !value?.variants?.[variantIndex])
    throw new Error('Choose a proposed copy variant.')
  return { text: value.variants[variantIndex] }
}
