import { APIError, type CollectionBeforeChangeHook } from 'payload'

/**
 * HARD-06 F6-10: the content status transition table.
 *
 * `content.status` was role-guarded (review-write-guard) but not
 * transition-guarded: a publisher could write `published -> draft` or
 * `archived -> published` directly, bypassing the unpublish/republish
 * actions and their side effects. This table names the legal direct
 * edges. Editorial-workflow actions (which run under
 * `context.editorialWorkflowAction`) keep their own path and are not
 * constrained here; system writes without a user are untouched, as in
 * the sibling review guard.
 */
export const CONTENT_STATUSES = [
  'draft',
  'review',
  'approved',
  'rejected',
  'scheduled',
  'published',
  'updated',
  'archived',
] as const
export type ContentStatus = (typeof CONTENT_STATUSES)[number]

const TRANSITIONS: Readonly<Record<ContentStatus, readonly ContentStatus[]>> = {
  draft: ['draft', 'review', 'scheduled', 'published', 'archived'],
  review: ['review', 'draft', 'approved', 'rejected', 'archived'],
  approved: ['approved', 'draft', 'scheduled', 'published', 'archived'],
  rejected: ['rejected', 'draft', 'review', 'archived'],
  scheduled: ['scheduled', 'draft', 'published', 'archived'],
  // A published record leaves publication only through the unpublish
  // action (-> archived) or a further edit cycle (-> updated); it
  // never drops straight back to draft.
  published: ['published', 'updated', 'archived'],
  updated: ['updated', 'published', 'archived'],
  // Restoring an archived record returns it to draft; republishing
  // goes through the normal publish actions from there.
  archived: ['archived', 'draft'],
}

export function canTransitionContentStatus(from: string, to: string): boolean {
  if (from === to) return true
  const allowed = TRANSITIONS[from as ContentStatus]
  return allowed ? allowed.includes(to as ContentStatus) : false
}

export const guardContentStatusTransition: CollectionBeforeChangeHook = async ({
  data,
  originalDoc,
  req,
  operation,
}) => {
  if (operation !== 'update' || !originalDoc) return data
  if (!req.user) return data
  if (req.context?.editorialWorkflowAction) return data
  const from = String(originalDoc.status ?? '')
  const to = data.status === undefined ? from : String(data.status)
  if (!canTransitionContentStatus(from, to))
    throw new APIError(
      `Content cannot move directly from ${from} to ${to}. Use the editorial workflow actions for this transition.`,
      403,
    )
  return data
}
