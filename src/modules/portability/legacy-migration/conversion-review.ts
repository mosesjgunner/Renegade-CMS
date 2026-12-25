import type { Payload, PayloadRequest } from 'payload'

import { checkOperatorSiteAccess } from '../../operations/operator-grants'
import type { LayoutBlock } from '../../public/page-builder'
import { layoutRevisionWriteContext } from '../../presentation/layout-revision-history'
import {
  readConversionReview,
  type LayoutRecordLike,
  type ConversionReview,
  type ConversionReviewDecision,
  type ConversionReviewDecisionKind,
} from '../conversion-review-state'
export * from '../conversion-review-state'

const historyOf = (record: LayoutRecordLike) =>
  Array.isArray(record.revisionHistory)
    ? (record.revisionHistory as Array<Record<string, unknown>>)
    : []

export class ConversionReviewError extends Error {}

/**
 * Record one operator decision on the layout's own history. Draft-only
 * in effect: the record's blocks, status and published state are never
 * touched here — content changes stay in the normal editor save.
 */
export async function recordConversionReviewDecision(
  payload: Payload,
  args: {
    layoutId: string
    user?: Parameters<typeof checkOperatorSiteAccess>[1]
    req?: PayloadRequest
    location: string
    decision: ConversionReviewDecisionKind
    replacementBlockId?: string
    expectedSourceHash?: string
  },
): Promise<ConversionReview> {
  const record = (await payload.findByID({
    collection: 'page-layouts',
    id: args.layoutId,
    depth: 0,
    overrideAccess: true,
  })) as unknown as Record<string, unknown> & LayoutRecordLike
  const siteId =
    typeof record.site === 'string'
      ? record.site
      : String((record.site as { id?: unknown } | undefined)?.id ?? '')
  if (args.user) {
    const allowed = await checkOperatorSiteAccess(payload, args.user, siteId, args.req)
    if (!allowed) throw new ConversionReviewError('Operator is not authorized for this site.')
  }
  const review = readConversionReview(record)
  if (!review) throw new ConversionReviewError('Layout has no conversion review.')
  const item = review.items.find((candidate) => candidate.location === args.location)
  if (!item) throw new ConversionReviewError(`Unknown conversion region ${args.location}.`)
  if (args.expectedSourceHash !== undefined && args.expectedSourceHash !== item.sourceHash)
    throw new ConversionReviewError('Source changed; reload the current conversion review.')
  if (review.sourceId.startsWith('figma-local:') && args.expectedSourceHash !== item.sourceHash)
    throw new ConversionReviewError('Review the current design source before accepting this item.')
  if (item.state === 'conflict-unresolved')
    throw new ConversionReviewError('Resolve the local edit conflict through re-import first.')
  if (!['accepted', 'replaced', 'media-resolved'].includes(args.decision))
    throw new ConversionReviewError('Unknown conversion decision.')
  if (
    (args.decision === 'replaced' || args.decision === 'media-resolved') &&
    !args.replacementBlockId
  ) {
    throw new ConversionReviewError('A replacement block is required for this decision.')
  }
  if (args.replacementBlockId) {
    const blocks = Array.isArray(record.blocks) ? (record.blocks as LayoutBlock[]) : []
    if (!blocks.some((block) => block.id === args.replacementBlockId)) {
      throw new ConversionReviewError('Replacement block is not part of this draft.')
    }
  }
  const decision: ConversionReviewDecision = {
    location: args.location,
    sourceHash: item.sourceHash,
    decision: args.decision,
    replacementBlockId: args.replacementBlockId,
    decidedAt: new Date().toISOString(),
  }
  const history = historyOf(record)
  await payload.update({
    collection: 'page-layouts',
    id: args.layoutId,
    overrideAccess: args.user ? false : true,
    ...(args.req ? { req: args.req } : {}),
    context: layoutRevisionWriteContext(),
    data: {
      revisionHistory: [
        ...history,
        {
          revision: Number(record.revision ?? 1),
          blocks: Array.isArray(record.blocks) ? record.blocks : [],
          unknownBlocks: [],
          action: 'conversion-review',
          source: review.sourceId.startsWith('figma-local:')
            ? 'figma-conversion'
            : 'wordpress-conversion',
          savedAt: decision.decidedAt,
          review: { decisions: [decision] },
        },
      ],
    },
  } as never)
  const updated = (await payload.findByID({
    collection: 'page-layouts',
    id: args.layoutId,
    depth: 0,
    overrideAccess: true,
  })) as unknown as LayoutRecordLike
  const next = readConversionReview(updated)
  if (!next) throw new ConversionReviewError('Conversion review disappeared after update.')
  return next
}
