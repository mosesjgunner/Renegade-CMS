/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-06 WS-2 — signed, expiring private-delivery URLs for DAM media (#13).
 *
 * Until this pass the only private-delivery mechanism was a live staff
 * session: an authenticated owner/administrator/staff user who also
 * passes checkOperatorSiteAccess for the asset's site. A private link
 * lets such a staff user mint a time-boxed, tamper-evident URL they can
 * hand to a non-staff recipient:
 *
 *   v1.<base64url(JSON { a: assetId, s: siteId, exp })>.<base64url(sig)>
 *   sig = HMAC-SHA256(payload-part, PAYLOAD_SECRET)
 *
 * The token is stateless (nothing is stored). Verification is
 * timing-safe on the signature, then checks expiry and the asset id,
 * and finally RE-CHECKS live policy against the current asset row:
 * the asset must still exist and must not be tombstoned, removed from
 * discovery, quarantined or failed, and its rights must not have
 * expired / be embargoed / be unapproved (mediaRightsIssue).
 *
 * What the link substitutes for: ONLY the published-backing / staff
 * session requirement of the delivery routes. It never substitutes
 * for the rights or state checks above — a link minted while rights
 * were valid stops working the moment rights lapse.
 *
 * Minting requires the same bar as the staff fallback on the delivery
 * route: an authenticated owner/administrator/staff user who passes
 * checkOperatorSiteAccess for the asset's site. Tombstoned /
 * quarantined assets cannot be minted for at all.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Payload } from 'payload'

import { loadConfig } from '../core/config'
import { checkOperatorSiteAccess } from '../operations/operator-grants'
import { mediaRightsIssue, MediaWorkflowError, type DamMetadata } from './workflow'

type Doc = Record<string, any>

const relationId = (value: unknown): string =>
  typeof value === 'string' ? value : String((value as Doc | null)?.id ?? '')

export const PRIVATE_LINK_DEFAULT_TTL_SECONDS = 3600
export const PRIVATE_LINK_MAX_TTL_SECONDS = 7 * 24 * 3600

const base64url = (bytes: Buffer | string) => Buffer.from(bytes).toString('base64url')

const sign = (payloadPart: string, secret: string) =>
  createHmac('sha256', secret).update(payloadPart).digest()

const isTombstonedOrQuarantined = (asset: Doc) => {
  const dam = (asset.dam ?? {}) as Doc
  return (
    asset.retentionMode === 'tombstone' ||
    dam.retentionMode === 'tombstone' ||
    Boolean(asset.removeFromDiscovery) ||
    Boolean(dam.removeFromDiscovery) ||
    asset.processingState === 'quarantined'
  )
}

async function loadAsset(payload: Payload, assetId: string): Promise<Doc | null> {
  return (await payload
    .findByID({ collection: 'media-assets', id: assetId, depth: 0, overrideAccess: true } as never)
    .catch(() => null)) as Doc | null
}

/** Live state + rights gate shared by minting and verification. */
function assertLinkableState(asset: Doc) {
  if (isTombstonedOrQuarantined(asset) || asset.processingState === 'failed')
    throw new MediaWorkflowError('Media is not available for private delivery.', 404)
  const issue = mediaRightsIssue(asset as DamMetadata)
  if (issue) throw new MediaWorkflowError(issue, 409)
}

export async function mintPrivateMediaLink(
  payload: Payload,
  user: Doc | null | undefined,
  input: { assetId: string; ttlSeconds?: number },
): Promise<{ token: string; url: string; expiresAt: string }> {
  if (!user || !['owner', 'administrator', 'staff'].includes(String(user.role)))
    throw new MediaWorkflowError('Staff access is required.', 403)
  const asset = await loadAsset(payload, input.assetId)
  if (!asset) throw new MediaWorkflowError('Media asset not found.', 404)
  const siteId = relationId(asset.site)
  if (!(await checkOperatorSiteAccess(payload, user as never, siteId)))
    throw new MediaWorkflowError('Site scope access denied.', 403)
  assertLinkableState(asset)
  const ttl = Math.min(
    Math.max(1, Math.floor(input.ttlSeconds ?? PRIVATE_LINK_DEFAULT_TTL_SECONDS)),
    PRIVATE_LINK_MAX_TTL_SECONDS,
  )
  const exp = Math.floor(Date.now() / 1000) + ttl
  const payloadPart = base64url(JSON.stringify({ a: String(asset.id), s: siteId, exp }))
  const secret = loadConfig().payloadSecret
  const token = `v1.${payloadPart}.${base64url(sign(payloadPart, secret))}`
  return {
    token,
    url: `/media/${String(asset.id)}?ml=${token}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  }
}

/**
 * Verify a private-link token for `assetId`. Returns true only when
 * the signature is valid (timing-safe), the token is unexpired, the
 * embedded asset id matches, and the asset's LIVE state + rights
 * still allow delivery. Every failure returns false — callers must
 * not learn which check failed.
 */
export async function verifyPrivateMediaLink(
  payload: Payload,
  token: string | null | undefined,
  assetId: string,
): Promise<boolean> {
  try {
    if (!token || typeof token !== 'string') return false
    const parts = token.split('.')
    if (parts.length !== 3 || parts[0] !== 'v1') return false
    const [, payloadPart, signaturePart] = parts as [string, string, string]
    const secret = loadConfig().payloadSecret
    const expected = sign(payloadPart, secret)
    const presented = Buffer.from(signaturePart, 'base64url')
    if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) return false
    const claims = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')) as {
      a?: unknown
      s?: unknown
      exp?: unknown
    }
    if (String(claims.a ?? '') !== assetId) return false
    if (typeof claims.exp !== 'number' || claims.exp <= Math.floor(Date.now() / 1000)) return false
    const asset = await loadAsset(payload, assetId)
    if (!asset) return false
    if (String(claims.s ?? '') !== relationId(asset.site)) return false
    if (isTombstonedOrQuarantined(asset) || asset.processingState === 'failed') return false
    if (mediaRightsIssue(asset as DamMetadata)) return false
    return true
  } catch {
    return false
  }
}
