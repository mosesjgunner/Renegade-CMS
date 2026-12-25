import { layoutRevisionWriteContext } from '../../presentation/layout-revision-history'
import { createHash } from 'node:crypto'
import type { Payload, PayloadRequest } from 'payload'
import type { LayoutBlock } from '../../public/page-builder'
import {
  activeConversionHistory,
  hashLayoutBlock,
  planConversionMerge,
  readConversionBinding,
  type ConversionBinding,
  type ConversionConflict,
} from '../legacy-migration/conversion-apply'
import type { SourceRegionReport, WordpressConversion } from '../legacy-migration/wordpress-blocks'
import type { FigmaHandoffPreview } from './figma-preview'

const hash = (s: string) => createHash('sha256').update(s).digest('hex')
export class DesignApplyConflict extends Error {}
export type DesignConflictChoice = [string, 'keep-local' | 'accept-source']
export type DesignConflict = ConversionConflict
type ConflictReview = {
  choices: DesignConflictChoice[]
  matches: (conflicts: ConversionConflict[]) => boolean
}

/** One source layer owns a top-level native block; nested and flattened
 * source layers remain reviewable, but never acquire duplicate ownership. */
export function nativeDesignConversion(preview: FigmaHandoffPreview) {
  const blocks = preview.layout.blocks
  const report: SourceRegionReport[] = preview.report.map((row) => ({
    location: `figma:${row.sourceId}`,
    blockName: row.sourceType,
    sourceHash: row.sourceHash,
    sourceBytes: row.sourceBytes,
    outcome:
      row.outcome === 'unsupported'
        ? 'quarantined'
        : row.outcome === 'excluded'
          ? 'dropped-empty'
          : row.outcome === 'mapped'
            ? 'converted'
            : 'approximated',
    targetIds: row.targetIds,
    reason: row.reason,
  }))
  const ownership = blocks.map((block) => {
    const owner = preview.report.find(
      (row) => `figma-${hash(row.sourceId).slice(0, 24)}` === block.id,
    )
    const entry = report.find((row) => row.location === `figma:${owner?.sourceId}`)
    if (!owner || !entry || !entry.targetIds.includes(block.id))
      throw new Error('Native design ownership could not be established.')
    return { ...entry, targetIds: [block.id] }
  })
  const coverage: WordpressConversion['coverage'] = {
    regions: report.length,
    converted: preview.coverage.mapped,
    approximated: preview.coverage.approximated,
    omitted: 0,
    quarantined: preview.coverage.unsupported,
    droppedEmpty: preview.coverage.excluded,
    unaccounted: 0,
  }
  return { conversion: { blocks, report, coverage }, ownership }
}

/** Called only while the canonical layout revision write lock is held.
 * A single native Payload update commits blocks, source review and history.
 * No provider input or raw source JSON persists and publication is disabled. */
export async function applyReviewedDesign(
  payload: Payload,
  req: PayloadRequest,
  record: Record<string, unknown>,
  preview: FigmaHandoffPreview,
  sameSource: boolean,
  resolution?: ConflictReview,
) {
  const history = Array.isArray(record.revisionHistory) ? record.revisionHistory : []
  const active = activeConversionHistory(record)
  const last = [...active].reverse().find((row) => row.action === 'conversion-apply')
  const previousSource = last?.designSource as FigmaHandoffPreview['source'] | undefined
  const binding = readConversionBinding(record)
  const revision = Number(record.revision)
  if (binding && (!previousSource || last?.source !== 'figma-conversion'))
    throw new DesignApplyConflict(
      'This draft already has another conversion source. Use a separate page.',
    )
  if (previousSource && previousSource.frameId !== preview.source.frameId)
    throw new DesignApplyConflict(
      'This draft belongs to another design frame. Use a separate page.',
    )
  if (previousSource?.sha256 === preview.source.sha256) {
    if (resolution)
      throw new DesignApplyConflict('Conflict review is stale. Preview the current draft again.')
    return { layout: record, applied: false, conflicts: [] }
  }
  if (previousSource && !sameSource)
    throw new DesignApplyConflict(
      'Confirm this updated file belongs to the same design before reimporting.',
    )
  const { conversion, ownership } = nativeDesignConversion(preview)
  const current = Array.isArray(record.blocks) ? (record.blocks as LayoutBlock[]) : []
  const previouslyOwned = new Set(binding?.regions.flatMap((region) => region.targetIds) ?? [])
  if (
    conversion.blocks.some(
      (block) => current.some((b) => b.id === block.id) && !previouslyOwned.has(block.id),
    )
  )
    throw new DesignApplyConflict(
      'Native block identity collides with independently authored content.',
    )
  let plan = planConversionMerge(current, binding, conversion, undefined, ownership)
  if (resolution) {
    const locations = new Set(plan.conflicts.map((conflict) => conflict.location))
    if (
      !locations.size ||
      !resolution.matches(plan.conflicts) ||
      resolution.choices.length !== locations.size ||
      new Set(resolution.choices.map(([location]) => location)).size !== locations.size ||
      resolution.choices.some(
        ([location, choice]) =>
          !locations.has(location) || (choice !== 'keep-local' && choice !== 'accept-source'),
      )
    )
      throw new DesignApplyConflict(
        'Conflict review is stale or incomplete. Preview and review the current conflicts again.',
      )
    plan = planConversionMerge(
      current,
      binding,
      conversion,
      Object.fromEntries(resolution.choices),
      ownership,
    )
    if (plan.conflicts.length)
      throw new DesignApplyConflict(
        'Some choices cannot be applied. Resolve the remaining conflicts manually.',
      )
  }
  if (plan.conflicts.length) return { layout: record, applied: false, conflicts: plan.conflicts }
  const nextBinding: ConversionBinding = {
    sourceId: binding?.sourceId ?? `figma-local:${preview.source.sha256}`,
    path: String(record.path),
    appliedAt: new Date().toISOString(),
    regions: plan.newRegions,
  }
  const nextRevision = revision + 1
  const existingCheckpoint = history.find((entry) => entry?.revision === revision)
  if (
    existingCheckpoint &&
    (!Array.isArray(existingCheckpoint.blocks) ||
      existingCheckpoint.blocks.length !== current.length ||
      current.some(
        (block, index) =>
          block.id !== existingCheckpoint.blocks[index]?.id ||
          hashLayoutBlock(block) !== hashLayoutBlock(existingCheckpoint.blocks[index]),
      ))
  )
    throw new DesignApplyConflict(
      'The saved revision does not match its rollback snapshot. Save the working draft as a new revision first.',
    )
  const checkpoint = existingCheckpoint
    ? []
    : [
        {
          revision,
          blocks: current,
          unknownBlocks: record.unknownBlocks ?? [],
          savedAt: nextBinding.appliedAt,
        },
      ]
  const updated = await payload.update({
    collection: 'page-layouts',
    id: String(record.id),
    overrideAccess: false,
    req,
    context: { ...layoutRevisionWriteContext(), publishPresentation: false },
    data: {
      blocks: plan.merged,
      revision: nextRevision,
      revisionHistory: [
        ...history,
        ...checkpoint,
        {
          revision: nextRevision,
          blocks: plan.merged,
          unknownBlocks: record.unknownBlocks ?? [],
          action: 'conversion-apply',
          source: 'figma-conversion',
          savedAt: nextBinding.appliedAt,
          designSource: preview.source,
          conversion: nextBinding,
          report: conversion.report,
          coverage: conversion.coverage,
          ...(resolution ? { conflictResolutions: resolution.choices } : {}),
        },
      ],
    },
  } as never)
  return { layout: updated, applied: true, conflicts: [] }
}
