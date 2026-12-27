import { randomUUID } from 'node:crypto'
import type { Payload } from 'payload'
import type { AiWorkflowTarget } from '../ai/workflows'
import { assertSemanticPathAvailable } from '../public/semantic-path-assertion'
import { validateLayout, type PageLayout } from '../public/page-builder'
import { docToLayout } from './composition'
import { compileAiDesignDrafts, compileAiSectionImprovement } from './ai-design-compiler'
import { assertCanonicalLayoutReferences } from './layout-reference-validation'
import { layoutRevisionWriteContext } from './layout-revision-history'
import { validateAiDesignSection } from './ai-design-plan'

/** Caller owns the proposal transaction, site/record access and the same
 * layout revision lock used by the manual builder. Never publishes. */
export async function saveReviewedSiteDesign(
  payload: Payload,
  basePayload: Payload,
  target: AiWorkflowTarget,
  output: unknown,
  original: unknown,
  proposalId: string,
) {
  if (target.collection !== 'page-layouts') throw new Error('Layout proposal required.')
  const layout = docToLayout(target.doc)
  const source = original as { revision?: number; blockId?: string; section?: { kind?: string } }
  if (source?.revision !== layout.revision) throw new Error('The draft revision changed.')
  const drafts =
    target.task === 'site.design-draft'
      ? compileAiDesignDrafts(layout, output, () => randomUUID())
      : (() => {
          if (target.task !== 'site.improve-section' || !source.blockId)
            throw new Error('A reviewed section is required.')
          const section = validateAiDesignSection(output)
          if (source.section?.kind !== section.kind)
            throw new Error('The proposed section type changed.')
          return [
            {
              layout: compileAiSectionImprovement(layout, source.blockId, section),
              assetSuggestions: section.assetSearch
                ? [{ blockId: source.blockId, query: section.assetSearch }]
                : [],
            },
          ]
        })()
  // Caller holds a write-reservation for page-layouts while checking and
  // creating a multi-page plan. Check every new path before any write.
  for (const draft of drafts) {
    const proposed = draft.layout
    if (proposed.siteId !== target.siteId) throw new Error('Layout scope changed.')
    if (proposed.id !== layout.id) {
      // The general path checker tolerates missing optional collections.
      // A failed optional Payload read must not abort our write transaction.
      // Its external snapshot is read-only; the held table reservation plus
      // strict transactional layout lookup enforces new-page uniqueness.
      await assertSemanticPathAvailable({
        payload: basePayload,
        collection: 'page-layouts',
        siteId: target.siteId,
        path: proposed.path,
      })
      const collision = await payload.find({
        collection: 'page-layouts',
        where: { and: [{ site: { equals: target.siteId } }, { path: { equals: proposed.path } }] },
        depth: 0,
        limit: 1,
        overrideAccess: true,
      })
      if (collision.docs.length) throw new Error('The proposed path is already occupied.')
    }
    const checked = validateLayout(proposed)
    await assertCanonicalLayoutReferences(payload, checked.layout, target.siteId)
  }
  const history = Array.isArray(target.doc.revisionHistory) ? target.doc.revisionHistory : []
  const applied: {
    id: string
    path: string
    revision: number
    assetSuggestions: { blockId: string; query: string }[]
  }[] = []
  for (const draft of drafts) {
    const proposed: PageLayout = draft.layout
    const entry = {
      revision: proposed.revision,
      blocks: proposed.blocks,
      savedAt: new Date().toISOString(),
      proposalId,
    }
    const row =
      proposed.id === layout.id
        ? await payload.update({
            collection: 'page-layouts',
            id: layout.id,
            overrideAccess: false,
            context: { ...layoutRevisionWriteContext(), publishPresentation: false },
            data: {
              name: proposed.name,
              blocks: proposed.blocks,
              revision: proposed.revision,
              revisionHistory: [...history, entry],
            },
          } as never)
        : await payload.create({
            collection: 'page-layouts',
            overrideAccess: false,
            context: { ...layoutRevisionWriteContext(), publishPresentation: false },
            data: {
              site: target.siteId,
              name: proposed.name,
              path: proposed.path,
              themeId: proposed.themeId,
              layoutVersion: proposed.version,
              surface: 'page',
              slot: 'main',
              status: 'draft',
              visibility: 'public',
              blocks: proposed.blocks,
              unknownBlocks: [],
              revision: 1,
              revisionHistory: [entry],
            },
          } as never)
    applied.push({
      id: String((row as { id: unknown }).id),
      path: proposed.path,
      revision: proposed.revision,
      assetSuggestions: draft.assetSuggestions,
    })
  }
  return applied
}
