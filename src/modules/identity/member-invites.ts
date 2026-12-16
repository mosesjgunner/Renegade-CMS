/* eslint-disable @typescript-eslint/no-explicit-any -- Payload documents are runtime-shaped at this boundary. */
/**
 * ACQ-01E — member invites (charter §8).
 *
 * Owner ruling (2026-12-16): a separate random revocable invite
 * token, never commerce referral codes — "invites are a different
 * thing than the affiliate". This module therefore shares nothing
 * with `commerce/referral-*`: no codes, no points, no commission,
 * no payout ledger, no cross-instance identity ("universal = inside
 * one install only"). An invite is a site-scoped link a member
 * explicitly creates so another person can find their way to this
 * site and, if they choose, join it.
 *
 * Privacy shape (the ACQ-01A Q2 bar the commerce codes failed):
 * - the token is 256 random bits (`inv_…`); only its SHA-256 hash
 *   is stored, and the token is shown to the inviter exactly once;
 * - no public member ID, email or other personal information is in
 *   the URL or needed to resolve it;
 * - revocation is per link and immediate, by the inviter or an
 *   operator;
 * - reporting is aggregate-only (`visitCount`, `joinCount`). The
 *   dedupe ledger (`member-invite-joins`) is identity-store private
 *   and is never returned to the inviter or an operator, so nobody
 *   can see who joined through a link;
 * - a join counts only for a genuinely new member whose confirmed
 *   registration carried this invite, exactly once per member, and
 *   never for the inviter themselves. A share-sheet completion, a
 *   visit, or an existing member signing in counts for nothing.
 */
import { createHash, randomBytes } from 'node:crypto'

import { isSafeSameSitePath } from '../public/redirect-manager'

type Doc = Record<string, any>
type Store = any

/** Abuse bound: active invite links one member may hold per site. */
export const MAX_ACTIVE_INVITES_PER_MEMBER = 5
/** Default invite lifetime when the member does not choose one. */
export const DEFAULT_INVITE_TTL_DAYS = 90

const TOKEN_PATTERN = /^inv_[A-Za-z0-9_-]{40,64}$/

export function isInviteToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_PATTERN.test(value)
}

export function inviteTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function mintInviteToken(): string {
  return `inv_${randomBytes(32).toString('base64url')}`
}

const relationId = (value: unknown): string | undefined => {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'object' && value && 'id' in value) return String((value as Doc).id)
  const str = String(value).trim()
  return str.length > 0 ? str : undefined
}

/**
 * Countable-visit classification, mirroring the ACQ-01C tracked-link
 * discipline: GET only, no prefetch/prerender purpose, no
 * `Sec-Fetch-Dest: empty`, a present non-bot user agent. HEAD,
 * crawlers and link-preview fetchers never count, and nothing about
 * the visitor is stored either way.
 */
const BOT_UA_PATTERN =
  /bot|crawler|spider|crawling|preview|facebookexternalhit|slurp|bingpreview|headless|monitor|pingdom|uptimerobot|curl\/|wget\/|python-requests|go-http-client|axios\/|node-fetch/i

export type InviteVisitSignals = {
  method?: string
  userAgent?: string | null
  purpose?: string | null
  secFetchDest?: string | null
}

export function isCountableInviteVisit(signals: InviteVisitSignals): boolean {
  if ((signals.method ?? 'GET').toUpperCase() !== 'GET') return false
  if (signals.purpose && /prefetch|prerender/i.test(signals.purpose)) return false
  if (signals.secFetchDest === 'empty') return false
  const ua = signals.userAgent?.trim()
  if (!ua) return false
  if (BOT_UA_PATTERN.test(ua)) return false
  return true
}

export type InviteSummary = {
  id: string
  label: string | null
  landingPath: string
  status: 'active' | 'revoked'
  expiresAt: string | null
  visitCount: number
  joinCount: number
  createdAt: string | null
}

/** Aggregate-only projection — never the token hash, never joiners. */
export function inviteSummary(doc: Doc): InviteSummary {
  return {
    id: String(doc.id),
    label: typeof doc.label === 'string' ? doc.label : null,
    landingPath: String(doc.landingPath ?? '/'),
    status: doc.status === 'revoked' ? 'revoked' : 'active',
    expiresAt: typeof doc.expiresAt === 'string' ? doc.expiresAt : null,
    visitCount: Number(doc.visitCount ?? 0),
    joinCount: Number(doc.joinCount ?? 0),
    createdAt: typeof doc.createdAt === 'string' ? doc.createdAt : null,
  }
}

function inviteIsLive(doc: Doc, now = new Date()): boolean {
  if (doc.status !== 'active') return false
  if (doc.expiresAt && new Date(String(doc.expiresAt)).getTime() <= now.getTime()) return false
  return true
}

/**
 * Create an invite for one member on one site. The raw token is
 * returned once, to the creator; only its hash persists. Landing
 * paths are same-site only — an invite can never become an open
 * redirect or point at another install.
 */
export async function createMemberInvite(
  payload: Store,
  input: {
    siteId: string
    memberId: string
    label?: string
    landingPath?: string
    ttlDays?: number
  },
): Promise<{ invite: InviteSummary; token: string }> {
  const landingPath = input.landingPath?.trim() || '/'
  if (!isSafeSameSitePath(landingPath))
    throw new Error('Invite landing path must be a safe same-site path.')
  const active = await payload.find({
    collection: 'member-invites',
    where: {
      and: [
        { site: { equals: input.siteId } },
        { inviter: { equals: input.memberId } },
        { status: { equals: 'active' } },
      ],
    },
    limit: MAX_ACTIVE_INVITES_PER_MEMBER + 1,
    depth: 0,
    overrideAccess: true,
  })
  const live = (active.docs as Doc[]).filter((doc) => inviteIsLive(doc))
  if (live.length >= MAX_ACTIVE_INVITES_PER_MEMBER)
    throw new Error(
      `You already have ${MAX_ACTIVE_INVITES_PER_MEMBER} active invite links on this site. Revoke one before creating another.`,
    )
  const ttlDays =
    Number.isFinite(input.ttlDays) && Number(input.ttlDays) > 0
      ? Math.min(Number(input.ttlDays), 365)
      : DEFAULT_INVITE_TTL_DAYS
  const token = mintInviteToken()
  const created = (await payload.create({
    collection: 'member-invites',
    data: {
      site: input.siteId,
      inviter: input.memberId,
      tokenHash: inviteTokenHash(token),
      label: input.label?.trim().slice(0, 120) || undefined,
      landingPath,
      status: 'active',
      expiresAt: new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000).toISOString(),
      visitCount: 0,
      joinCount: 0,
    },
    overrideAccess: true,
  })) as Doc
  return { invite: inviteSummary(created), token }
}

export async function listMemberInvites(
  payload: Store,
  input: { siteId: string; memberId: string },
): Promise<InviteSummary[]> {
  const found = await payload.find({
    collection: 'member-invites',
    where: {
      and: [{ site: { equals: input.siteId } }, { inviter: { equals: input.memberId } }],
    },
    sort: '-createdAt',
    limit: 50,
    depth: 0,
    overrideAccess: true,
  })
  return (found.docs as Doc[]).map(inviteSummary)
}

/** Revoke one of the member's own invites. Immediate and final. */
export async function revokeMemberInvite(
  payload: Store,
  input: { siteId: string; memberId: string; inviteId: string },
): Promise<InviteSummary> {
  const found = await payload.find({
    collection: 'member-invites',
    where: {
      and: [
        { id: { equals: input.inviteId } },
        { site: { equals: input.siteId } },
        { inviter: { equals: input.memberId } },
      ],
    },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const invite = found.docs[0] as Doc | undefined
  if (!invite) throw new Error('Invite not found.')
  if (invite.status === 'revoked') return inviteSummary(invite)
  const updated = (await payload.update({
    collection: 'member-invites',
    id: invite.id,
    data: { status: 'revoked', revokedAt: new Date().toISOString() },
    overrideAccess: true,
  })) as Doc
  return inviteSummary(updated)
}

export type InviteResolution =
  | { action: 'redirect'; landingPath: string; inviteId: string }
  | { action: 'gone' }
  | { action: 'not-found' }

/**
 * Resolve a presented token on one site. Unknown or malformed
 * tokens and tokens minted on another site are indistinguishable
 * (not-found); a known but revoked/expired invite is gone. A
 * countable human visit increments the aggregate counter; nothing
 * about the visitor is stored and no cookie is set.
 */
export async function resolveMemberInvite(
  payload: Store,
  input: { siteId: string; token: string; signals?: InviteVisitSignals },
): Promise<InviteResolution> {
  if (!isInviteToken(input.token)) return { action: 'not-found' }
  const found = await payload.find({
    collection: 'member-invites',
    where: { tokenHash: { equals: inviteTokenHash(input.token) } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const invite = found.docs[0] as Doc | undefined
  if (!invite || relationId(invite.site) !== input.siteId) return { action: 'not-found' }
  if (!inviteIsLive(invite)) return { action: 'gone' }
  const landingPath = String(invite.landingPath ?? '/')
  if (!isSafeSameSitePath(landingPath)) return { action: 'not-found' }
  if (input.signals && isCountableInviteVisit(input.signals)) {
    await payload.update({
      collection: 'member-invites',
      id: invite.id,
      data: {
        visitCount: Number(invite.visitCount ?? 0) + 1,
        lastVisitAt: new Date().toISOString(),
      },
      overrideAccess: true,
    })
  }
  return { action: 'redirect', landingPath, inviteId: String(invite.id) }
}

/**
 * Look up a live invite by token hash for the registration path.
 * Returns the invite row only when it is live on the given site;
 * used to satisfy an invite-only registration policy and to carry
 * attribution through the magic-link round trip without ever
 * storing the raw token.
 */
export async function findLiveInviteByHash(
  payload: Store,
  input: { siteId: string; tokenHash: string },
): Promise<Doc | null> {
  if (!/^[0-9a-f]{64}$/.test(input.tokenHash)) return null
  const found = await payload.find({
    collection: 'member-invites',
    where: { tokenHash: { equals: input.tokenHash } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const invite = found.docs[0] as Doc | undefined
  if (!invite || relationId(invite.site) !== input.siteId) return null
  return inviteIsLive(invite) ? invite : null
}

/**
 * Record a confirmed new-member join against an invite. Callers
 * invoke this only for a member created by the registration that
 * carried the invite — existing-member sign-ins, visits and share
 * completions never reach here. Deduplicated per (invite, member)
 * by the ledger's unique index; self-invites never count. Returns
 * whether this call counted the join.
 */
export async function recordInviteJoin(
  payload: Store,
  input: { siteId: string; tokenHash: string; memberId: string },
): Promise<boolean> {
  const invite = await findLiveInviteByHash(payload, input)
  if (!invite) return false
  if (relationId(invite.inviter) === input.memberId) return false
  try {
    await payload.create({
      collection: 'member-invite-joins',
      data: {
        invite: invite.id,
        member: input.memberId,
        joinedAt: new Date().toISOString(),
      },
      overrideAccess: true,
    })
  } catch {
    // Unique (invite, member) — this join was already counted.
    return false
  }
  await payload.update({
    collection: 'member-invites',
    id: invite.id,
    data: {
      joinCount: Number(invite.joinCount ?? 0) + 1,
      lastJoinAt: new Date().toISOString(),
    },
    overrideAccess: true,
  })
  return true
}
