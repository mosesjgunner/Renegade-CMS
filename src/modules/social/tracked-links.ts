/**
 * ACQ-01C — the first-party tracked-link service (charter §6.3).
 *
 * Two kinds of stable first-party URL, both resolved server-side on
 * the customer’s own domain by the public `/go/[key]` route:
 *
 * 1. **Tagged canonical destinations (preferred).** When a campaign
 *    already has a canonical destination, no redirect is needed at
 *    all: `buildTaggedDestination` appends the analytics module’s UTM
 *    policy to the canonical path. The canonical URL itself stays
 *    untagged and stable; the tagged form is the promotional URL.
 * 2. **Short tracked links.** When a short route is genuinely needed
 *    (print, podcast notes, a bio field), a link row stores an
 *    opaque key (`trk_…`, ~99 bits, no personal information) and a
 *    validated same-site target path. Resolution reads ONLY the
 *    stored row: a caller can never supply the destination, so the
 *    service cannot become an open redirect — external URLs,
 *    protocol-relative paths, encoded traversal and query/fragment
 *    parts are refused at creation with the redirect manager’s own
 *    validation, and re-checked at resolution.
 *
 * Honesty rules (charter §6.3, §9):
 * - a campaign’s ACQ-01A acquisition key resolves the same way, to
 *   the campaign’s stored destination — never to a caller’s path;
 * - revoked, retired and expired keys stop resolving immediately and
 *   answer 410; unknown keys answer 404; a key minted on another
 *   site never resolves here (resolution is always site-scoped);
 * - visits are counted only when they are plausibly human: a GET
 *   with no prefetch/prerender purpose and no known-bot user agent.
 *   HEAD never counts, crawlers never count, and nothing about the
 *   visitor is stored — the counter is an aggregate number on the
 *   link row, incremented only after the redirect decision is made;
 * - no tracked redirect is ever required to read a page: the target
 *   path works on its own, untagged.
 */
import { randomBytes } from 'node:crypto'

import type { Payload } from 'payload'

import { isSafeSameSitePath, normalizePath } from '../public/redirect-manager'
import { isAcquisitionKey } from './acquisition'

export class TrackedLinkError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
    this.name = 'TrackedLinkError'
  }
}

/* ------------------------------------------------------------------ */
/* Keys                                                                */
/* ------------------------------------------------------------------ */

const TRACKED_KEY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'
export const TRACKED_KEY_PATTERN = /^trk_[a-z2-9]{20}$/

export function generateTrackedLinkKey(): string {
  const bytes = randomBytes(20)
  let key = 'trk_'
  for (let i = 0; i < 20; i++) {
    key += TRACKED_KEY_ALPHABET[bytes[i] % TRACKED_KEY_ALPHABET.length]
  }
  return key
}

export const isTrackedLinkKey = (value: unknown): value is string =>
  typeof value === 'string' && TRACKED_KEY_PATTERN.test(value)

/** The reserved channel label for print/QR placements (charter §6.5). */
export const QR_CHANNEL = 'qr'

/* ------------------------------------------------------------------ */
/* Tagged canonical destinations                                       */
/* ------------------------------------------------------------------ */

const UTM_VALUE_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/

/** Sanitize one UTM value to the analytics policy’s safe alphabet. */
export const sanitizeUtmValue = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return UTM_VALUE_PATTERN.test(cleaned) ? cleaned : null
}

export type UtmTags = {
  campaign: string
  source: string
  medium?: string | null
  content?: string | null
}

/**
 * Append UTM tags to a same-site destination path. Refuses unsafe
 * paths outright (returns null) rather than tagging a bad target;
 * the result is a path-plus-query string, never an absolute URL, so
 * it cannot point off-site. Existing query strings on the target are
 * impossible by construction (target paths carry no query part).
 */
export function buildTaggedDestination(targetPath: unknown, tags: UtmTags): string | null {
  if (!isSafeSameSitePath(targetPath)) return null
  const campaign = sanitizeUtmValue(tags.campaign)
  const source = sanitizeUtmValue(tags.source)
  if (!campaign || !source) return null
  const params = new URLSearchParams()
  params.set('utm_campaign', campaign)
  params.set('utm_source', source)
  params.set('utm_medium', sanitizeUtmValue(tags.medium) ?? 'link')
  const content = sanitizeUtmValue(tags.content)
  if (content) params.set('utm_content', content)
  return `${normalizePath(targetPath)}?${params.toString()}`
}

/* ------------------------------------------------------------------ */
/* Visit classification                                                */
/* ------------------------------------------------------------------ */

const BOT_UA_PATTERN =
  /bot|crawler|spider|crawling|preview|facebookexternalhit|slurp|bingpreview|headless|monitor|pingdom|uptimerobot|curl\/|wget\/|python-requests|go-http-client|axios\/|node-fetch/i

export type VisitSignals = {
  method: string
  userAgent?: string | null
  purpose?: string | null
  secPurpose?: string | null
  secFetchDest?: string | null
}

/**
 * Whether a resolution counts as a human visit (charter §6.3: HEAD /
 * prefetch / bot traffic cannot count as human visits). Deliberately
 * conservative: anything automated-looking is excluded, and a
 * missing user agent is treated as automation, not a person.
 */
export function isCountableVisit(signals: VisitSignals): boolean {
  if (signals.method.toUpperCase() !== 'GET') return false
  const purpose = `${signals.purpose ?? ''} ${signals.secPurpose ?? ''}`.toLowerCase()
  if (purpose.includes('prefetch') || purpose.includes('prerender')) return false
  if ((signals.secFetchDest ?? '').toLowerCase() === 'empty') return false
  const ua = (signals.userAgent ?? '').trim()
  if (!ua) return false
  if (BOT_UA_PATTERN.test(ua)) return false
  return true
}

/* ------------------------------------------------------------------ */
/* Resolution decisions (pure)                                         */
/* ------------------------------------------------------------------ */

export type TrackedLinkRow = {
  id: string
  key: string
  targetPath: string
  channel?: string | null
  status?: string | null
  expiresAt?: string | null
  visitCount?: number | null
  campaignKey?: string | null
}

export type ResolutionDecision =
  | { action: 'redirect'; location: string }
  | { action: 'gone'; reason: 'revoked' | 'retired' | 'expired' }
  | { action: 'not-found' }

/**
 * Decide a stored link row’s fate at a moment in time. The redirect
 * location is the stored target re-validated as a safe same-site
 * path and tagged per the analytics UTM policy; a stored target that
 * no longer validates fails closed to not-found rather than
 * redirecting anywhere.
 */
export function decideTrackedLinkResolution(
  row: TrackedLinkRow | null,
  now: Date,
): ResolutionDecision {
  if (!row) return { action: 'not-found' }
  if (row.status === 'revoked') return { action: 'gone', reason: 'revoked' }
  if (row.status === 'retired') return { action: 'gone', reason: 'retired' }
  if (row.expiresAt && Date.parse(row.expiresAt) <= now.getTime()) {
    return { action: 'gone', reason: 'expired' }
  }
  const location = buildTaggedDestination(row.targetPath, {
    campaign: row.campaignKey ?? row.key,
    source: row.channel ?? 'tracked-link',
    medium: 'link',
    content: row.key,
  })
  if (!location) return { action: 'not-found' }
  return { action: 'redirect', location }
}

/* ------------------------------------------------------------------ */
/* Service                                                             */
/* ------------------------------------------------------------------ */

const relId = (value: unknown): string =>
  typeof value === 'string'
    ? value
    : String((value as { id?: unknown } | null | undefined)?.id ?? '')

export type CreateTrackedLinkInput = {
  siteId: string
  targetPath: string
  campaignId?: string | null
  channel?: string | null
  expiresAt?: string | null
}

/**
 * Create a tracked link. The target is validated with the redirect
 * manager’s same-site discipline; the key is generated here and
 * retried on the (astronomically unlikely) per-site collision.
 */
export async function createTrackedLink(
  payload: Payload,
  input: CreateTrackedLinkInput,
): Promise<{ id: string; key: string; targetPath: string }> {
  if (!isSafeSameSitePath(input.targetPath)) {
    throw new TrackedLinkError(
      'TRACKED_LINK_TARGET_UNSAFE',
      'Tracked-link targets must be safe same-site paths: no external URLs, protocol-relative paths, encoded traversal, or query/fragment parts.',
    )
  }
  const targetPath = normalizePath(input.targetPath)
  if (input.campaignId) {
    const campaign = await payload
      .findByID({
        collection: 'campaigns',
        id: input.campaignId,
        depth: 0,
        overrideAccess: true,
      })
      .catch(() => null)
    if (!campaign || relId((campaign as { site?: unknown }).site) !== input.siteId) {
      throw new TrackedLinkError(
        'TRACKED_LINK_CAMPAIGN_NOT_FOUND',
        'The campaign does not exist on this site.',
      )
    }
  }
  let lastError: unknown = null
  for (let attempt = 0; attempt < 5; attempt++) {
    const key = generateTrackedLinkKey()
    try {
      const created = await payload.create({
        collection: 'acquisition-links',
        data: {
          site: input.siteId,
          key,
          targetPath,
          campaign: input.campaignId ?? undefined,
          channel: input.channel ?? undefined,
          status: 'active',
          expiresAt: input.expiresAt ?? undefined,
          visitCount: 0,
        } as never,
        overrideAccess: true,
      })
      return { id: String(created.id), key, targetPath }
    } catch (error) {
      lastError = error
    }
  }
  throw new TrackedLinkError(
    'TRACKED_LINK_CREATE_FAILED',
    `Could not create a tracked link after retries: ${lastError instanceof Error ? lastError.message : 'unknown error'}`,
  )
}

/** Revoke (or retire) a link. Per-link, immediate, site-scoped. */
export async function setTrackedLinkStatus(
  payload: Payload,
  input: { siteId: string; linkId: string; status: 'revoked' | 'retired' | 'active' },
): Promise<{ id: string; status: string }> {
  const existing = await payload
    .findByID({ collection: 'acquisition-links', id: input.linkId, depth: 0, overrideAccess: true })
    .catch(() => null)
  if (!existing || relId((existing as { site?: unknown }).site) !== input.siteId) {
    throw new TrackedLinkError(
      'TRACKED_LINK_NOT_FOUND',
      'The tracked link does not exist on this site.',
    )
  }
  const updated = await payload.update({
    collection: 'acquisition-links',
    id: input.linkId,
    data: { status: input.status } as never,
    overrideAccess: true,
  })
  return { id: String(updated.id), status: input.status }
}

export type ResolveOutcome = ResolutionDecision & { linkId?: string; counted?: boolean }

/**
 * Resolve a key for a site. A `trk_` key reads its link row; an
 * `acq_` key reads its campaign and resolves to the campaign’s
 * stored destination (only when that destination is a safe same-site
 * path — a campaign whose destinationRef is a record reference or
 * anything else fails closed). A countable visit increments the
 * link’s aggregate counter; campaign-key resolutions are not counted
 * here (campaigns carry no counter — arrivals are measured by the
 * analytics module’s tagged-destination events, charter §9).
 */
export async function resolveTrackedKey(
  payload: Payload,
  input: { siteId: string; key: string; signals: VisitSignals; now?: Date },
): Promise<ResolveOutcome> {
  const now = input.now ?? new Date()
  if (isTrackedLinkKey(input.key)) {
    const found = await payload.find({
      collection: 'acquisition-links',
      where: {
        and: [{ site: { equals: input.siteId } }, { key: { equals: input.key } }],
      },
      limit: 1,
      depth: 1,
      overrideAccess: true,
    })
    const doc = found.docs[0] as unknown as Record<string, unknown> | undefined
    if (!doc) return { action: 'not-found' }
    const campaign = doc.campaign as Record<string, unknown> | string | null | undefined
    const row: TrackedLinkRow = {
      id: String(doc.id),
      key: String(doc.key),
      targetPath: String(doc.targetPath ?? ''),
      channel: (doc.channel as string | null) ?? null,
      status: (doc.status as string | null) ?? null,
      expiresAt: (doc.expiresAt as string | null) ?? null,
      visitCount: typeof doc.visitCount === 'number' ? doc.visitCount : 0,
      campaignKey:
        campaign && typeof campaign === 'object'
          ? ((campaign.acquisitionKey as string | null) ?? null)
          : null,
    }
    const decision = decideTrackedLinkResolution(row, now)
    if (decision.action !== 'redirect') return decision
    let counted = false
    if (isCountableVisit(input.signals)) {
      await payload
        .update({
          collection: 'acquisition-links',
          id: row.id,
          data: {
            visitCount: (row.visitCount ?? 0) + 1,
            lastVisitAt: now.toISOString(),
          } as never,
          overrideAccess: true,
        })
        .catch(() => null)
      counted = true
    }
    return { ...decision, linkId: row.id, counted }
  }
  if (isAcquisitionKey(input.key)) {
    const found = await payload.find({
      collection: 'campaigns',
      where: {
        and: [{ site: { equals: input.siteId } }, { acquisitionKey: { equals: input.key } }],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    const campaign = found.docs[0] as unknown as Record<string, unknown> | undefined
    if (!campaign) return { action: 'not-found' }
    if (campaign.visibility === 'private') return { action: 'not-found' }
    const destinationRef = campaign.destinationRef as string | null | undefined
    if (!destinationRef || !isSafeSameSitePath(destinationRef)) return { action: 'not-found' }
    const location = buildTaggedDestination(destinationRef, {
      campaign: input.key,
      source: 'campaign',
      medium: 'link',
    })
    if (!location) return { action: 'not-found' }
    return { action: 'redirect', location }
  }
  return { action: 'not-found' }
}
