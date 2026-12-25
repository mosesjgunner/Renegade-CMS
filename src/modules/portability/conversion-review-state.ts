import type { LayoutBlock } from '../public/page-builder'
import { activeConversionHistory } from '../presentation/layout-revision-history'
import type { ConversionBinding } from './legacy-migration/conversion-apply'
import type { SourceRegionReport } from './legacy-migration/wordpress-blocks'

/**
 * Conversion review for the normal builder (S2-14).
 *
 * The review is a read model over the layout record itself — the last
 * conversion report and binding persisted by S2-13's apply history,
 * the operator's review decisions (also history entries on the same
 * record), and the current draft blocks. Nothing here creates a second
 * persistence path: draft edits keep flowing through the normal layout
 * save, decisions are appended to the record's own history by the
 * normal update API, and publication is gated in the normal layout
 * route by `conversionPublicationBlockers`.
 *
 * Item states:
 * - `ready` — converted (or content-free by design) and in sync;
 * - `needs-acceptance` — an approximation the operator must accept;
 * - `needs-replacement` — quarantined source (unsupported block,
 *   script, missing media) that must be replaced with a normal
 *   component, resolved with acquired media, or explicitly accepted
 *   as omitted;
 * - `conflict-unresolved` — the source region changed but its binding
 *   did not (S2-13 preserved a local edit); resolve by re-importing
 *   with an explicit resolution, never from this panel.
 *
 * Decisions are keyed to the region's source hash: when the source
 * changes, a stale acceptance stops applying and the item returns to
 * its unresolved state.
 */
export type ConversionReviewDecisionKind = 'accepted' | 'replaced' | 'media-resolved'

export type ConversionReviewDecision = {
  location: string
  sourceHash: string
  decision: ConversionReviewDecisionKind
  replacementBlockId?: string
  decidedAt: string
}

export type ConversionReviewItem = {
  location: string
  blockName: string | null
  outcome: SourceRegionReport['outcome']
  reason?: string
  sourceHash: string
  targetIds: string[]
  targetPresent: boolean[]
  state: 'ready' | 'needs-acceptance' | 'needs-replacement' | 'conflict-unresolved'
  decision?: ConversionReviewDecision
}

export type ConversionReview = {
  sourceId: string
  path: string
  appliedAt: string
  items: ConversionReviewItem[]
  blockers: ConversionReviewItem[]
  publishable: boolean
}

export type LayoutRecordLike = {
  blocks?: unknown
  revisionHistory?: unknown
}

/** All review decisions ever recorded, latest per location winning. */
export function readConversionDecisions(record: LayoutRecordLike): ConversionReviewDecision[] {
  const byLocation = new Map<string, ConversionReviewDecision>()
  for (const entry of activeConversionHistory(record)) {
    if (entry?.action !== 'conversion-review') continue
    const decisions = (entry.review as { decisions?: ConversionReviewDecision[] } | undefined)
      ?.decisions
    if (!Array.isArray(decisions)) continue
    for (const decision of decisions) byLocation.set(decision.location, decision)
  }
  return [...byLocation.values()]
}

function latestApplyEntry(
  record: LayoutRecordLike,
): { report: SourceRegionReport[]; binding: ConversionBinding } | null {
  const history = activeConversionHistory(record)
  for (let index = history.length - 1; index >= 0; index--) {
    const entry = history[index]
    if (entry?.action !== 'conversion-apply') continue
    const binding = entry.conversion as ConversionBinding | undefined
    if (!binding) continue
    const report = Array.isArray(entry.report) ? (entry.report as SourceRegionReport[]) : []
    return { report, binding }
  }
  return null
}

export function readConversionReview(record: LayoutRecordLike): ConversionReview | null {
  const applied = latestApplyEntry(record)
  if (!applied) return null
  const { report, binding } = applied
  const decisions = new Map(
    readConversionDecisions(record).map((decision) => [decision.location, decision]),
  )
  const blocks = Array.isArray(record.blocks) ? (record.blocks as LayoutBlock[]) : []
  const blockById = new Map<string, LayoutBlock>()
  const add = (block: LayoutBlock) => {
    blockById.set(block.id, block)
    const children = block.props?.children
    if (Array.isArray(children)) children.forEach((child) => add(child as LayoutBlock))
  }
  blocks.forEach(add)
  const boundByLocation = new Map(binding.regions.map((region) => [region.location, region]))

  const items: ConversionReviewItem[] = report
    .filter((entry) => entry.outcome !== 'dropped-empty')
    .map((entry) => {
      const bound = boundByLocation.get(entry.location)
      const decision = decisions.get(entry.location)
      const validDecision =
        decision && decision.sourceHash === entry.sourceHash ? decision : undefined
      const targetIds = bound?.targetIds ?? entry.targetIds
      const targetPresent = targetIds.map((id) => blockById.has(id))
      let state: ConversionReviewItem['state'] = 'ready'
      if (bound && bound.sourceHash !== entry.sourceHash) {
        state = 'conflict-unresolved'
      } else if (entry.outcome === 'approximated') {
        state = validDecision?.decision === 'accepted' ? 'ready' : 'needs-acceptance'
      } else if (entry.outcome === 'quarantined') {
        if (
          validDecision &&
          (validDecision.decision === 'accepted' ||
            ((validDecision.decision === 'replaced' ||
              validDecision.decision === 'media-resolved') &&
              validDecision.replacementBlockId &&
              blockById.has(validDecision.replacementBlockId)))
        ) {
          state = 'ready'
        } else {
          state = 'needs-replacement'
        }
      }
      return {
        location: entry.location,
        blockName: entry.blockName,
        outcome: entry.outcome,
        reason: entry.reason,
        sourceHash: entry.sourceHash,
        targetIds,
        targetPresent,
        state,
        decision: validDecision,
      }
    })

  /* Locally edited blocks whose content diverged from the applied
     output are ordinary draft edits, not review items; they become
     blockers only when the source also moved (the hash mismatch
     above), which is exactly S2-13's unresolved-conflict state. */
  const blockers = items.filter((item) => item.state !== 'ready')
  return {
    sourceId: binding.sourceId,
    path: binding.path,
    appliedAt: binding.appliedAt,
    items,
    blockers,
    publishable: blockers.length === 0,
  }
}

/** Publication gate: unresolved required items, or an empty list. */
export function conversionPublicationBlockers(record: LayoutRecordLike): ConversionReviewItem[] {
  return readConversionReview(record)?.blockers ?? []
}
