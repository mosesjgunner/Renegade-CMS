export const reviewActions = {
  warn: {
    label: 'Record a warning',
    scope: 'object',
    consequence:
      'Records a warning and closes this case. It does not remove content or restrict the account. Notification delivery is not confirmed here.',
  },
  quarantine: {
    label: 'Restrict content',
    scope: 'object',
    consequence:
      'Hides or restricts the reported content and closes this case. The moderation record is kept.',
  },
  remove: {
    label: 'Remove content',
    scope: 'object',
    consequence:
      'Removes the reported content from normal viewing and closes this case. The moderation record is kept.',
  },
  reinstate: {
    label: 'Restore content',
    scope: 'object',
    consequence:
      'Restores the reported content and closes this case. This can also revoke all active sanctions for its author on this site, not just this item.',
  },
  lock_thread: {
    label: 'Lock discussion',
    scope: 'object',
    consequence:
      'Locks the full discussion, including when the report was about one reply. This does not delete existing replies.',
  },
  suspend_posting: {
    label: 'Suspend posting',
    scope: 'site_global',
    consequence:
      'Restricts the affected member on this site wherever posting sanctions are checked. It does not change other sites. No automatic expiry is set.',
  },
  ban_member: {
    label: 'Ban member on this site',
    scope: 'site_global',
    consequence:
      'Records a site-wide ban for the affected member. It does not delete the account or apply to other sites. No automatic expiry is set.',
  },
  no_action: {
    label: 'Close without action',
    scope: 'object',
    consequence: 'Closes this case without changing the content or applying a sanction.',
  },
} as const

export type ReviewAction = keyof typeof reviewActions

const targetLabels: Record<string, string> = {
  post: 'Forum post',
  discussion: 'Discussion',
  comment: 'Comment',
  member_profile: 'Member profile',
  message: 'Private-message report',
}

export const moderationTargetLabel = (target: string) => targetLabels[target] ?? 'Reported item'
export const moderationActionLabel = (action: string) =>
  Object.hasOwn(reviewActions, action)
    ? reviewActions[action as ReviewAction].label
    : 'Moderation action'

export function actionsForTarget(target: string): ReviewAction[] {
  if (target === 'message' || !Object.hasOwn(targetLabels, target)) return []
  const options: ReviewAction[] = ['warn', 'no_action']
  if (target === 'post' || target === 'discussion' || target === 'comment')
    options.push('quarantine', 'remove', 'reinstate')
  if (target === 'discussion' || target === 'comment') options.push('lock_thread')
  options.push('suspend_posting', 'ban_member')
  return options
}

const textExcerpt = (value: unknown, max: number) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''

/** Allowlisted queue copy, never original HTML, participant IDs or private/message bodies. */
export function moderationEvidence(targetType: string, snapshot: unknown) {
  const evidence =
    snapshot && typeof snapshot === 'object' && 'target' in snapshot ? snapshot.target : null
  const entry =
    evidence && typeof evidence === 'object' ? (evidence as Record<string, unknown>) : {}
  const kind = moderationTargetLabel(targetType)
  if (targetType === 'message') return { title: kind, excerpt: '', withheld: true }
  if (targetType === 'discussion') {
    const title = textExcerpt(entry.title, 150)
    return {
      title: entry.visibility === 'public' && title ? title : kind,
      excerpt: '',
      withheld: entry.visibility !== 'public',
    }
  }
  if (targetType === 'member_profile') return { title: kind, excerpt: '', withheld: true }
  if (
    (targetType === 'post' || targetType === 'comment') &&
    entry.discussionVisibility === 'public'
  )
    return { title: kind, excerpt: textExcerpt(entry.body, 400), withheld: false }
  // Older report snapshots did not store the parent discussion’s visibility.
  // Do not guess or use a later visibility change to disclose old evidence.
  return { title: kind, excerpt: '', withheld: true }
}
