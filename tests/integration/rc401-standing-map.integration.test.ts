import { describe, expect, it } from 'vitest'

import { evaluateCommunityPolicy } from '../../src/modules/community/policy'
import { postingStandingDecision } from '../../src/modules/community/site-standing'
import type { CommunityActor } from '../../src/modules/community/contracts'

/**
 * RC4-01 Worker C — CHARACTERIZATION tests for the member-standing map.
 *
 * These tests pin TODAY's behavior (base main 364fb0d). They are NOT
 * model-C assertions. Model C (owner decision, 2026-11-12) requires
 * posting/commenting/Space participation to require joining the site;
 * the pins below document that the community policy layer currently
 * has no standing input at all, so a member who never joined a site
 * is treated identically to one who did.
 *
 * Pure-function pins only: the DB-backed integration harness
 * (scripts/run-integration.mjs) requires a dedicated
 * *_release_acceptance database and a full demo seed, which is
 * disproportionate for pinning a policy function that takes no
 * standing input. The DB-backed paths that consume this policy
 * (service.ts comment/thread/reply flows) inherit its decisions.
 */

const activeMember: CommunityActor = {
  kind: 'member',
  memberId: 'member-a',
  status: 'active',
  isStaff: false,
  isModerator: false,
}

const openTarget = { siteId: 'site-b', status: 'open', commentsPolicy: 'open' }

describe('RC4-01 standing map — characterization of current behavior', () => {
  it('postingStandingDecision never enables enforcement (owner decision still required)', () => {
    expect(postingStandingDecision(false)).toEqual({
      decision: 'owner-decision-required',
      enforcementEnabled: false,
      wouldRequireJoin: true,
    })
    expect(postingStandingDecision(true).enforcementEnabled).toBe(false)
  })

  it('an active member with NO site standing row may comment, reply, and create threads', () => {
    // The actor/context types carry no standing or joined flag at all:
    // resolveCommunityActor (service.ts) only derives isModerator from
    // member-site-roles, never a plain-member joined state, and
    // evaluateCommunityPolicy never consults the roles table.
    for (const action of ['comment', 'reply', 'create_thread', 'react', 'report'] as const) {
      expect(
        evaluateCommunityPolicy({ siteId: 'site-b', actor: activeMember }, openTarget, action)
          .allowed,
      ).toBe(true)
    }
  })

  it('an anonymous actor is denied write actions (authentication gate exists)', () => {
    const anonymous: CommunityActor = { kind: 'anonymous', isStaff: false, isModerator: false }
    const decision = evaluateCommunityPolicy(
      { siteId: 'site-b', actor: anonymous },
      openTarget,
      'comment',
    )
    expect(decision).toMatchObject({
      allowed: false,
      reason: 'authentication_required',
      status: 401,
    })
  })

  it('a globally non-active member is denied every action, including reads (installation-wide gate)', () => {
    const suspended: CommunityActor = { ...activeMember, status: 'disabled' }
    for (const action of ['comment', 'read'] as const) {
      expect(
        evaluateCommunityPolicy(
          { siteId: 'site-b', actor: suspended },
          { siteId: 'site-b', visibility: 'public' },
          action,
        ),
      ).toMatchObject({ allowed: false, reason: 'member_suspended', status: 403 })
    }
  })

  it("a 'restricted' member is treated exactly like a suspended one by the policy layer", () => {
    // memberMayAuthenticate (member-identity.ts) lets a restricted
    // member sign in, and groups.ts lets one join groups — but
    // evaluateCommunityPolicy step 2 rejects any status !== 'active'
    // for every action. This inconsistency is pinned, not endorsed.
    const restricted = {
      ...activeMember,
      status: 'restricted',
    } as unknown as CommunityActor
    expect(
      evaluateCommunityPolicy(
        { siteId: 'site-b', actor: restricted },
        { siteId: 'site-b', visibility: 'public' },
        'read',
      ),
    ).toMatchObject({ allowed: false, reason: 'member_suspended' })
  })

  it('cross-site targets are denied (tenant boundary is enforced at the policy layer)', () => {
    expect(
      evaluateCommunityPolicy(
        { siteId: 'site-a', actor: activeMember },
        { siteId: 'site-b', status: 'open', commentsPolicy: 'open' },
        'comment',
      ),
    ).toMatchObject({ allowed: false, reason: 'cross_site_forbidden', status: 403 })
  })

  it('moderation requires a privileged actor; a plain joined member has no moderation authority', () => {
    expect(
      evaluateCommunityPolicy({ siteId: 'site-b', actor: activeMember }, openTarget, 'moderate'),
    ).toMatchObject({ allowed: false, reason: 'moderator_privilege_required', status: 403 })
    const moderator: CommunityActor = { ...activeMember, isModerator: true }
    expect(
      evaluateCommunityPolicy({ siteId: 'site-b', actor: moderator }, openTarget, 'moderate')
        .allowed,
    ).toBe(true)
  })
})
