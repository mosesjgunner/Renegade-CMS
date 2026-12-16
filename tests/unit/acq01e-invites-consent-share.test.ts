/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * ACQ-01E — visitor conversion, member invites, consent closures
 * (charter §8; owner rulings 2026-12-16).
 *
 * Unit proof with an in-memory store:
 * - invite tokens are random, hashed at rest, revocable, site-scoped,
 *   capped per member, and reported aggregate-only;
 * - a join counts once per new member, never for the inviter;
 * - `doubleOptIn: false` no longer force-activates anyone — every
 *   public signup stays pending until the address confirms;
 * - share eligibility never exposes private/premium/draft content;
 * - the return-path validator refuses open redirects.
 */
import { describe, expect, it } from 'vitest'

import { requestNewsletterSubscription } from '../../src/modules/audience/service'
import {
  createMemberInvite,
  inviteTokenHash,
  isCountableInviteVisit,
  isInviteToken,
  listMemberInvites,
  MAX_ACTIVE_INVITES_PER_MEMBER,
  recordInviteJoin,
  resolveMemberInvite,
  revokeMemberInvite,
} from '../../src/modules/identity/member-invites'
import { validateSignInReturnPath } from '../../src/modules/identity/sign-in-return'
import { isShareablePublic } from '../../src/modules/public/share'

function matches(doc: any, where: any): boolean {
  if (!where) return true
  return Object.entries(where).every(([key, condition]: [string, any]) => {
    if (key === 'and') return (condition as any[]).every((part) => matches(doc, part))
    if (key === 'usedAt') return !doc.usedAt
    if (key === 'expiresAt' && condition?.greater_than)
      return new Date(String(doc.expiresAt)) > new Date()
    if (condition?.equals !== undefined) return String(doc[key]) === String(condition.equals)
    if (condition?.in) return condition.in.includes(doc[key])
    if (condition?.not_equals !== undefined) return doc[key] !== condition.not_equals
    return true
  })
}

function fakeStore(seed: Record<string, any[]> = {}) {
  const rows = new Map<string, any[]>(Object.entries(seed))
  const all = (collection: string): any[] => rows.get(collection) ?? []
  const payload: any = {
    find: async ({ collection, where, limit }: any) => {
      const docs = all(collection).filter((doc) => matches(doc, where))
      return { docs: limit ? docs.slice(0, limit) : docs }
    },
    findByID: async ({ collection, id }: any) =>
      all(collection).find((doc) => String(doc.id) === String(id)) ?? null,
    create: async ({ collection, data }: any) => {
      if (collection === 'member-invite-joins') {
        const dupe = all(collection).some(
          (doc) => doc.invite === data.invite && doc.member === data.member,
        )
        if (dupe) throw new Error('unique violation')
      }
      const doc = {
        id: `${collection}-${all(collection).length + 1}`,
        createdAt: new Date().toISOString(),
        ...data,
      }
      rows.set(collection, [...all(collection), doc])
      return doc
    },
    update: async ({ collection, id, data }: any) => {
      const doc = all(collection).find((row) => String(row.id) === String(id))
      Object.assign(doc, data)
      return doc
    },
    jobs: { queue: async () => undefined },
  }
  return { payload, all }
}

const HUMAN = {
  method: 'GET',
  userAgent:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
}

describe('ACQ-01E member invites', () => {
  it('mints a random token, stores only its hash, and reports aggregate-only', async () => {
    const { payload, all } = fakeStore()
    const { invite, token } = await createMemberInvite(payload, {
      siteId: 'site-1',
      memberId: 'member-1',
      label: 'Book club',
      landingPath: '/articles/welcome',
    })
    expect(isInviteToken(token)).toBe(true)
    const row = all('member-invites')[0]
    expect(row.tokenHash).toBe(inviteTokenHash(token))
    expect(JSON.stringify(row)).not.toContain(token)
    expect(invite).toMatchObject({ label: 'Book club', status: 'active', joinCount: 0 })
    expect(invite).not.toHaveProperty('tokenHash')
    const listed = await listMemberInvites(payload, { siteId: 'site-1', memberId: 'member-1' })
    expect(listed).toHaveLength(1)
    expect(JSON.stringify(listed)).not.toContain('member-1')
  })

  it('refuses external or traversal landing paths and caps active invites', async () => {
    const { payload } = fakeStore()
    await expect(
      createMemberInvite(payload, {
        siteId: 'site-1',
        memberId: 'member-1',
        landingPath: 'https://evil.example/phish',
      }),
    ).rejects.toThrow(/same-site/)
    await expect(
      createMemberInvite(payload, {
        siteId: 'site-1',
        memberId: 'member-1',
        landingPath: '//evil.example',
      }),
    ).rejects.toThrow(/same-site/)
    for (let i = 0; i < MAX_ACTIVE_INVITES_PER_MEMBER; i++) {
      await createMemberInvite(payload, { siteId: 'site-1', memberId: 'member-1' })
    }
    await expect(
      createMemberInvite(payload, { siteId: 'site-1', memberId: 'member-1' }),
    ).rejects.toThrow(/active invite links/)
  })

  it('resolves site-scoped, counts only human visits, and revocation is immediate', async () => {
    const { payload, all } = fakeStore()
    const { invite, token } = await createMemberInvite(payload, {
      siteId: 'site-1',
      memberId: 'member-1',
      landingPath: '/events/picnic',
    })
    await expect(
      resolveMemberInvite(payload, { siteId: 'site-2', token, signals: HUMAN }),
    ).resolves.toEqual({ action: 'not-found' })
    await expect(
      resolveMemberInvite(payload, { siteId: 'site-1', token: 'inv_forged', signals: HUMAN }),
    ).resolves.toEqual({ action: 'not-found' })
    await expect(
      resolveMemberInvite(payload, {
        siteId: 'site-1',
        token,
        signals: { method: 'HEAD', userAgent: HUMAN.userAgent },
      }),
    ).resolves.toMatchObject({ action: 'redirect', landingPath: '/events/picnic' })
    expect(all('member-invites')[0].visitCount).toBe(0)
    await resolveMemberInvite(payload, { siteId: 'site-1', token, signals: HUMAN })
    await resolveMemberInvite(payload, {
      siteId: 'site-1',
      token,
      signals: { method: 'GET', userAgent: 'Googlebot/2.1' },
    })
    expect(all('member-invites')[0].visitCount).toBe(1)
    await revokeMemberInvite(payload, {
      siteId: 'site-1',
      memberId: 'member-1',
      inviteId: invite.id,
    })
    await expect(
      resolveMemberInvite(payload, { siteId: 'site-1', token, signals: HUMAN }),
    ).resolves.toEqual({ action: 'gone' })
  })

  it('counts a confirmed join once per member and never for the inviter', async () => {
    const { payload, all } = fakeStore()
    const { token } = await createMemberInvite(payload, {
      siteId: 'site-1',
      memberId: 'member-1',
    })
    const hash = inviteTokenHash(token)
    await expect(
      recordInviteJoin(payload, { siteId: 'site-1', tokenHash: hash, memberId: 'member-1' }),
    ).resolves.toBe(false)
    await expect(
      recordInviteJoin(payload, { siteId: 'site-1', tokenHash: hash, memberId: 'member-2' }),
    ).resolves.toBe(true)
    await expect(
      recordInviteJoin(payload, { siteId: 'site-1', tokenHash: hash, memberId: 'member-2' }),
    ).resolves.toBe(false)
    await expect(
      recordInviteJoin(payload, { siteId: 'site-2', tokenHash: hash, memberId: 'member-3' }),
    ).resolves.toBe(false)
    expect(all('member-invites')[0].joinCount).toBe(1)
  })

  it('classifies countable visits like the tracked-link service', () => {
    expect(isCountableInviteVisit(HUMAN)).toBe(true)
    expect(isCountableInviteVisit({ method: 'HEAD', userAgent: HUMAN.userAgent })).toBe(false)
    expect(isCountableInviteVisit({ method: 'GET', userAgent: 'curl/8.0' })).toBe(false)
    expect(isCountableInviteVisit({ ...HUMAN, purpose: 'prefetch' })).toBe(false)
    expect(isCountableInviteVisit({ method: 'GET', userAgent: null })).toBe(false)
  })
})

describe('ACQ-01E consent closure: single opt-in is gone', () => {
  it('a doubleOptIn:false list still leaves the signup pending confirmation', async () => {
    const { payload, all } = fakeStore({
      'audience-lists': [
        { id: 'list-1', site: 'site-1', name: 'Legacy list', status: 'active', doubleOptIn: false },
      ],
    })
    const result = await requestNewsletterSubscription(payload, {
      siteId: 'site-1',
      listId: 'list-1',
      email: 'reader@example.test',
      locale: 'en',
      consentWording: 'I agree.',
      source: 'public-subscribe',
    })
    expect(result.status).toBe('pending')
    expect(all('subscribers')[0].status).toBe('pending')
    expect(all('audience-memberships')[0].status).toBe('pending')
    expect(all('subscriber-confirmation-tokens')).toHaveLength(1)
    const confirmed = all('consent-events').filter(
      (event) => event.event === 'double-opt-in-confirmed',
    )
    expect(confirmed).toHaveLength(0)
  })
})

describe('ACQ-01E share eligibility and return paths', () => {
  it('only public, published, ungated content is shareable', () => {
    expect(isShareablePublic({ status: 'published', visibility: 'public' })).toBe(true)
    expect(isShareablePublic({ status: 'draft', visibility: 'public' })).toBe(false)
    expect(isShareablePublic({ status: 'published', visibility: 'members' })).toBe(false)
    expect(isShareablePublic({ status: 'published', visibility: 'private' })).toBe(false)
    expect(
      isShareablePublic({ status: 'published', visibility: 'public', requiredEntitlement: 'pro' }),
    ).toBe(false)
    expect(
      isShareablePublic({
        status: 'published',
        visibility: 'public',
        publishedAt: new Date(Date.now() + 60_000).toISOString(),
      }),
    ).toBe(false)
  })

  it('return paths refuse open redirects', () => {
    expect(validateSignInReturnPath('/events/picnic')).toBe('/events/picnic')
    expect(validateSignInReturnPath('https://evil.example')).toBeNull()
    expect(validateSignInReturnPath('//evil.example')).toBeNull()
    expect(validateSignInReturnPath('/\\evil.example')).toBeNull()
    expect(validateSignInReturnPath('')).toBeNull()
    expect(validateSignInReturnPath(undefined)).toBeNull()
  })
})
