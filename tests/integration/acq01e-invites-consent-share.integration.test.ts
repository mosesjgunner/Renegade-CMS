/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * ACQ-01E — visitor conversion, member invites, consent closures
 * (charter §8), real-Payload acceptance on a migrations-built DB.
 *
 * Proves:
 * - an invite persists hashed, resolves site-scoped with aggregate
 *   visit counting, and revocation stops it immediately;
 * - a new member joining through the invite (invite-only policy)
 *   counts exactly one join, returns to the preserved same-site
 *   path, and records membership consent distinct from marketing;
 * - an existing member signing in with the same invite counts
 *   nothing, and a revoked invite satisfies no registration;
 * - `doubleOptIn: false` no longer force-activates: the signup
 *   stays pending until the address confirms, and the list flag
 *   itself is pinned on;
 * - automation add-list without a consent event for that list
 *   leaves the membership pending; with one, it activates.
 */
import { randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { triggerAutomations } from '../../src/modules/audience/automation-executor'
import { CONFIRMED_SUBSCRIPTION_TRIGGER } from '../../src/modules/audience/automation-sources'
import { audienceDigest } from '../../src/modules/audience/contracts'
import {
  confirmDoubleOptIn,
  requestNewsletterSubscription,
} from '../../src/modules/audience/service'
import { consumeMagicLink, issueMagicLink } from '../../src/modules/identity/member-identity'
import {
  createMemberInvite,
  inviteTokenHash,
  recordInviteJoin,
  resolveMemberInvite,
  revokeMemberInvite,
} from '../../src/modules/identity/member-invites'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'

const nonce = randomUUID().slice(0, 8)
let payload: Payload
let siteId = ''
let otherSiteId = ''
let inviterId = ''

const HUMAN = {
  method: 'GET',
  userAgent:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
}

const createSite = async (label: string, policy = 'open') =>
  payload.create({
    collection: 'sites',
    data: {
      name: `ACQ-01E ${label} ${nonce}`,
      slug: `acq01e-${label}-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: policy,
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  })

beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  payload = await getPayload({ config })
  siteId = String((await createSite('main', 'invite')).id)
  otherSiteId = String((await createSite('other')).id)
  const inviter = await payload.create({
    collection: 'members',
    data: { displayName: `ACQ-01E inviter ${nonce}`, status: 'active' } as never,
    overrideAccess: true,
  })
  inviterId = String(inviter.id)
})

describe('ACQ-01E member invites', () => {
  it('persists hashed, resolves site-scoped, counts human visits, revokes immediately', async () => {
    const { invite, token } = await createMemberInvite(payload, {
      siteId,
      memberId: inviterId,
      label: 'Integration invite',
      landingPath: '/articles/welcome',
    })
    const row = (await payload.findByID({
      collection: 'member-invites' as never,
      id: invite.id,
      depth: 0,
      overrideAccess: true,
    })) as any
    expect(row.tokenHash).toBe(inviteTokenHash(token))
    expect(JSON.stringify(row)).not.toContain(token)

    await expect(
      resolveMemberInvite(payload, { siteId: otherSiteId, token, signals: HUMAN }),
    ).resolves.toEqual({ action: 'not-found' })
    await expect(
      resolveMemberInvite(payload, { siteId, token, signals: HUMAN }),
    ).resolves.toMatchObject({ action: 'redirect', landingPath: '/articles/welcome' })
    await resolveMemberInvite(payload, {
      siteId,
      token,
      signals: { method: 'GET', userAgent: 'Googlebot/2.1' },
    })
    const after = (await payload.findByID({
      collection: 'member-invites' as never,
      id: invite.id,
      depth: 0,
      overrideAccess: true,
    })) as any
    expect(Number(after.visitCount)).toBe(1)

    await revokeMemberInvite(payload, { siteId, memberId: inviterId, inviteId: invite.id })
    await expect(resolveMemberInvite(payload, { siteId, token, signals: HUMAN })).resolves.toEqual({
      action: 'gone',
    })
  })

  it('a new member joins through the invite under invite-only policy, counted once, returning to the preserved path', async () => {
    const { invite, token } = await createMemberInvite(payload, {
      siteId,
      memberId: inviterId,
      landingPath: '/events/picnic',
    })
    const email = `acq01e-join-${nonce}@example.test`
    const issued = await issueMagicLink(payload as never, email, new Date(), {
      inviteToken: token,
      siteId,
      nextPath: '/events/picnic',
    })
    expect(issued.token).toBeTruthy()
    const result = await consumeMagicLink(payload as never, issued.token!, new Date(), {
      policy: 'invite',
    })
    expect(result).toMatchObject({
      createdMember: true,
      nextPath: '/events/picnic',
      invite: { siteId },
    })
    // The route records the join for a newly created member only.
    await expect(
      recordInviteJoin(payload, {
        siteId,
        tokenHash: result!.invite!.tokenHash,
        memberId: result!.memberId,
      }),
    ).resolves.toBe(true)
    await expect(
      recordInviteJoin(payload, {
        siteId,
        tokenHash: result!.invite!.tokenHash,
        memberId: result!.memberId,
      }),
    ).resolves.toBe(false)
    const row = (await payload.findByID({
      collection: 'member-invites' as never,
      id: invite.id,
      depth: 0,
      overrideAccess: true,
    })) as any
    expect(Number(row.joinCount)).toBe(1)

    // Membership consent recorded, distinct from marketing: no list
    // membership was created for the new member.
    const audits = await payload.find({
      collection: 'identity-audit-events',
      where: {
        and: [
          { member: { equals: result!.memberId } },
          { event: { equals: 'member.membership_consent_recorded' } },
        ],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(audits.docs).toHaveLength(1)
    expect((audits.docs[0] as any).details).toMatchObject({
      basis: 'membership',
      marketingConsent: false,
    })

    // Existing member signing in again with the invite counts nothing.
    const again = await issueMagicLink(payload as never, email, new Date(Date.now() + 61_000), {
      inviteToken: token,
      siteId,
      nextPath: 'https://evil.example/phish',
    })
    const second = await consumeMagicLink(payload as never, again.token!, new Date(), {
      policy: 'invite',
    })
    expect(second?.createdMember).toBe(false)
    expect(second?.nextPath).toBeUndefined()
    const after = (await payload.findByID({
      collection: 'member-invites' as never,
      id: invite.id,
      depth: 0,
      overrideAccess: true,
    })) as any
    expect(Number(after.joinCount)).toBe(1)
  })

  it('a revoked invite satisfies no invite-only registration', async () => {
    const { invite, token } = await createMemberInvite(payload, {
      siteId,
      memberId: inviterId,
    })
    await revokeMemberInvite(payload, { siteId, memberId: inviterId, inviteId: invite.id })
    const issued = await issueMagicLink(
      payload as never,
      `acq01e-revoked-${nonce}@example.test`,
      new Date(),
      { inviteToken: token, siteId },
    )
    const result = await consumeMagicLink(payload as never, issued.token!, new Date(), {
      policy: 'invite',
    })
    expect(result).toBeNull()
  })
})

describe('ACQ-01E consent closures', () => {
  it('doubleOptIn:false is pinned on and never force-activates a signup', async () => {
    const list = (await payload.create({
      collection: 'audience-lists',
      data: {
        site: siteId,
        name: `ACQ-01E legacy list ${nonce}`,
        status: 'active',
        doubleOptIn: false,
      } as never,
      overrideAccess: true,
    })) as any
    expect(list.doubleOptIn).toBe(true)
    const email = `acq01e-legacy-${nonce}@example.test`
    const result = await requestNewsletterSubscription(payload, {
      siteId,
      listId: String(list.id),
      email,
      locale: 'en',
      consentWording: 'I agree.',
      source: 'public-subscribe',
    })
    expect(result.status).toBe('pending')
    const subscriber = (
      await payload.find({
        collection: 'subscribers',
        where: { and: [{ site: { equals: siteId } }, { email: { equals: email } }] },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      } as never)
    ).docs[0] as any
    expect(subscriber.status).toBe('pending')
    const membership = (
      await payload.find({
        collection: 'audience-memberships',
        where: {
          and: [{ subscriber: { equals: subscriber.id } }, { audienceList: { equals: list.id } }],
        },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      } as never)
    ).docs[0] as any
    expect(membership.status).toBe('pending')
    // Confirmation from the inbox is what activates — and only that.
    expect(result.token).toBeTruthy()
    const confirmed = (await confirmDoubleOptIn(payload, result.token!)) as any
    expect(confirmed.status).toBe('active')
  })

  it('automation add-list without consent for that list stays pending; with consent it activates', async () => {
    const listA = (await payload.create({
      collection: 'audience-lists',
      data: { site: siteId, name: `ACQ-01E list A ${nonce}`, status: 'active' } as never,
      overrideAccess: true,
    })) as any
    const listB = (await payload.create({
      collection: 'audience-lists',
      data: { site: siteId, name: `ACQ-01E list B ${nonce}`, status: 'active' } as never,
      overrideAccess: true,
    })) as any
    const email = `acq01e-auto-${nonce}@example.test`
    const subscriber = (await payload.create({
      collection: 'subscribers',
      data: {
        site: siteId,
        email,
        emailHash: audienceDigest(email),
        status: 'active',
        verifiedAt: new Date().toISOString(),
      } as never,
      overrideAccess: true,
    })) as any
    // Confirmed for list A only.
    await payload.create({
      collection: 'audience-memberships',
      data: {
        subscriber: subscriber.id,
        audienceList: listA.id,
        status: 'active',
        source: 'form',
        confirmedAt: new Date().toISOString(),
      } as never,
      overrideAccess: true,
    })
    await payload.create({
      collection: 'consent-events',
      data: {
        site: siteId,
        subscriber: subscriber.id,
        audienceList: listA.id,
        event: 'double-opt-in-confirmed',
        basis: 'consent',
        occurredAt: new Date().toISOString(),
      } as never,
      overrideAccess: true,
    })
    const definition = (await payload.create({
      collection: 'automation-definitions',
      data: {
        site: siteId,
        name: `ACQ-01E add-list ${nonce}`,
        version: '1',
        status: 'active',
        trigger: { type: CONFIRMED_SUBSCRIPTION_TRIGGER },
        actions: [{ type: 'add-list', listId: String(listB.id) }],
        requiresApproval: true,
        reentryPolicy: 'after-exit',
        approvedAt: new Date().toISOString(),
      } as never,
      overrideAccess: true,
    })) as any
    await triggerAutomations(payload, {
      siteId,
      triggerType: CONFIRMED_SUBSCRIPTION_TRIGGER,
      subscriberId: String(subscriber.id),
      sourceEventId: `acq01e-${nonce}-1`,
    })
    const membershipB = async () =>
      (
        await payload.find({
          collection: 'audience-memberships',
          where: {
            and: [
              { subscriber: { equals: subscriber.id } },
              { audienceList: { equals: listB.id } },
            ],
          },
          limit: 1,
          depth: 0,
          overrideAccess: true,
        } as never)
      ).docs[0] as any
    expect((await membershipB())?.status).toBe('pending')
    const run = (
      await payload.find({
        collection: 'automation-runs',
        where: { definition: { equals: definition.id } },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      } as never)
    ).docs[0] as any
    expect(JSON.stringify(run.outcome)).toContain('pending-consent')

    // Once the subscriber confirms list B themselves, add-list may
    // activate the pending membership.
    await payload.create({
      collection: 'consent-events',
      data: {
        site: siteId,
        subscriber: subscriber.id,
        audienceList: listB.id,
        event: 'double-opt-in-confirmed',
        basis: 'consent',
        occurredAt: new Date().toISOString(),
      } as never,
      overrideAccess: true,
    })
    await triggerAutomations(payload, {
      siteId,
      triggerType: CONFIRMED_SUBSCRIPTION_TRIGGER,
      subscriberId: String(subscriber.id),
      sourceEventId: `acq01e-${nonce}-2`,
    })
    expect((await membershipB())?.status).toBe('active')
  })
})
