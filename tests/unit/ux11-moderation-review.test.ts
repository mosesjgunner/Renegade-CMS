import { describe, expect, it } from 'vitest'
import {
  actionsForTarget,
  moderationEvidence,
  reviewActions,
} from '@/modules/community/moderation-review'
import { postingStandingDecision } from '@/modules/community/site-standing'

describe('UX-11 moderation review', () => {
  it('aligns review choices to the engine’s actual target and scope', () => {
    expect(actionsForTarget('message')).toEqual([])
    expect(actionsForTarget('member_profile')).not.toContain('remove')
    expect(actionsForTarget('post')).not.toContain('lock_thread')
    expect(actionsForTarget('comment')).toContain('lock_thread')
    expect(reviewActions.lock_thread.consequence).toContain('full discussion')
    expect(reviewActions.ban_member.scope).toBe('site_global')
    expect(reviewActions.suspend_posting.scope).toBe('site_global')
    expect(reviewActions.reinstate.consequence).toContain('all active sanctions')
    expect(postingStandingDecision(false).enforcementEnabled).toBe(false)
  })

  it('projects bounded public evidence without leaking archived private evidence', () => {
    const target = {
      id: 'hidden-id',
      body: 'Public ' + 'x'.repeat(500),
      discussionVisibility: 'public',
      authorId: 'hidden-author',
    }
    const projected = moderationEvidence('comment', { target })
    expect(projected.excerpt).toHaveLength(400)
    expect(JSON.stringify(projected)).not.toMatch(/hidden-id|hidden-author/)
    expect(
      moderationEvidence('comment', { target: { ...target, discussionVisibility: 'members' } }),
    ).toMatchObject({ excerpt: '', withheld: true })
    expect(
      moderationEvidence('post', { target: { body: 'Old evidence with no visibility' } }),
    ).toMatchObject({ excerpt: '', withheld: true })
    expect(
      moderationEvidence('message', {
        target: { bodyHtml: 'Private message', senderId: 'hidden-author' },
      }),
    ).toEqual({ title: 'Private-message report', excerpt: '', withheld: true })
    expect(
      moderationEvidence('discussion', {
        target: { visibility: 'private', title: 'Private title' },
      }),
    ).toMatchObject({ title: 'Discussion', withheld: true })
  })
})
