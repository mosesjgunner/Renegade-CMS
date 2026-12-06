import { randomUUID } from 'node:crypto'

import {
  createLocalJWKSet,
  decodeJwt,
  decodeProtectedHeader,
  exportJWK,
  importJWK,
  importPKCS8,
  jwtVerify,
  SignJWT,
  type JWK,
  type KeyLike,
} from 'jose'

import { safeFetch } from '../core/external-boundary'
import { digest, memberMayAuthenticate, type IdentityStore } from './member-identity'

/**
 * RC3-21 #63 — Renegade ID, bounded local slice.
 *
 * A member enrolls once (a `linked-identities` row with
 * `providerKey: 'renegade-id'`; `kind: 'oauth'` because the assertion
 * protocol is OAuth/OIDC-shaped and the pg enum for `kind` has no
 * renegade-id value). The install then issues short-lived RS256
 * assertions signed with an env-sourced install key, and any relying
 * party can verify them against the install's published JWKS — provided
 * the enrollment is still active. Revocation sets `revokedAt` on the
 * enrollment row and verification consults the row on every call, so
 * revocation actually revokes. Cross-install federation is out of scope.
 *
 * Configuration mirrors the ActivityPub env pattern
 * (`src/modules/network/tasks.ts`): `RENEGADE_ID_PRIVATE_KEY_PEM`
 * (literal `\n` escapes are unescaped) and `RENEGADE_ID_KEY_ID`.
 * Absent either → the feature is unconfigured and routes return 503.
 *
 * Challenge nonces: `identity-tokens.purpose` is a closed select with no
 * renegade-id value, so nonces are NOT stored there. A nonce is instead
 * a short-lived (5 min) RS256 signed token carrying a `jti`; verified
 * `jti`s are remembered in-process so a nonce is single-use within a
 * process. (Cross-process single-use would need a shared store; the
 * 5-minute expiry bounds the replay window meanwhile.)
 *
 * RC4-12 #63 hardening:
 * - Scopes are allowlisted (`RENEGADE_ID_ALLOWED_SCOPES`); enrollment
 *   refuses anything outside it.
 * - Every enrollment carries a `generation` in its metadata (starts at
 *   1). Revoke tombstones the row; re-enrollment increments the
 *   generation. Assertions embed the generation and verification
 *   requires an exact match, so an assertion issued before a revoke can
 *   never revive after a re-enroll.
 * - Assertions may carry an audience (the relying-party origin).
 *   Verification enforces it when the token carries one; tokens without
 *   `aud` from the original local slice keep verifying locally.
 * - Key rotation: `RENEGADE_ID_PREVIOUS_PUBLIC_KEYS` (JSON array of
 *   `{ kid, jwk }`) publishes previous public keys in the JWKS and lets
 *   local verification accept them by `kid` during the rotation window.
 * - Assertion `jti`s are single-presentation within a process (bounded
 *   in-process map, pruned on expiry). RESIDUAL BEARER WINDOW: an
 *   assertion is still a bearer token — anyone holding it can present
 *   it once within its 10-minute TTL (and, across processes, once per
 *   process) until it expires or the enrollment is revoked/generation-
 *   bumped. The live enrollment + member-status check on every verify
 *   is what bounds that window; there is no cross-process replay store.
 * - Cross-install seam: `renegade-id-trusted-issuers` records name the
 *   issuers this install trusts; `verifyRemoteAssertion` verifies a
 *   remote assertion against the issuer's published JWKS and then
 *   performs a LIVE status check against the issuer, so a revoke on the
 *   issuer side refuses here too.
 */

export const RENEGADE_ID_PROVIDER_KEY = 'renegade-id'
/** The only scopes a Renegade ID enrollment may ever grant (RC4-12). */
export const RENEGADE_ID_ALLOWED_SCOPES = ['profile.read'] as const
export const RENEGADE_ID_DEFAULT_SCOPES = ['profile.read'] as const
export const RENEGADE_ID_ASSERTION_TTL_SECONDS = 600
export const RENEGADE_ID_CHALLENGE_TTL_SECONDS = 300

export type RenegadeIdPreviousKey = { kid: string; jwk: JWK }

export type RenegadeIdConfig = {
  privateKeyPem: string
  keyId: string
  appUrl: string
  /** Previous public keys kept verifiable during a rotation window. */
  previousPublicKeys?: RenegadeIdPreviousKey[]
}

export type RenegadeIdRefusal = {
  ok: false
  reason:
    | 'not_configured'
    | 'not_enrolled'
    | 'enrollment_revoked'
    | 'enrollment_expired'
    | 'invalid_assertion'
    | 'expired_assertion'
    | 'insufficient_scope'
    | 'nonce_mismatch'
    | 'profile_not_found'
    | 'member_not_active'
    | 'generation_mismatch'
    | 'audience_mismatch'
    | 'assertion_replayed'
    | 'issuer_not_trusted'
    | 'trust_disabled'
}

export type VerifiedRenegadeId = {
  ok: true
  memberId: string
  subject: string
  handle: string
  scopes: string[]
}

export function loadRenegadeIdConfig(
  env: Record<string, string | undefined> = process.env,
): RenegadeIdConfig | null {
  const privateKeyPem = env.RENEGADE_ID_PRIVATE_KEY_PEM?.replace(/\\n/g, '\n')
  const keyId = env.RENEGADE_ID_KEY_ID
  if (!privateKeyPem || !keyId) return null
  const appUrl = (env.APP_URL ?? 'http://localhost:3000').replace(/\/+$/, '')
  return { privateKeyPem, keyId, appUrl, previousPublicKeys: parsePreviousPublicKeys(env) }
}

/** `RENEGADE_ID_PREVIOUS_PUBLIC_KEYS`: JSON array of `{ kid, jwk }`. Bad entries are dropped. */
export function parsePreviousPublicKeys(
  env: Record<string, string | undefined>,
): RenegadeIdPreviousKey[] {
  const raw = env.RENEGADE_ID_PREVIOUS_PUBLIC_KEYS
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (entry): entry is RenegadeIdPreviousKey =>
        Boolean(entry) &&
        typeof entry === 'object' &&
        typeof (entry as { kid?: unknown }).kid === 'string' &&
        Boolean((entry as { jwk?: unknown }).jwk) &&
        typeof (entry as { jwk?: unknown }).jwk === 'object',
    )
  } catch {
    return []
  }
}

const keyCache = new Map<string, Promise<KeyLike>>()
function privateKey(config: RenegadeIdConfig): Promise<KeyLike> {
  const cacheKey = `${config.keyId}:${digest(config.privateKeyPem)}`
  let pending = keyCache.get(cacheKey)
  if (!pending) {
    pending = importPKCS8(config.privateKeyPem, 'RS256')
    keyCache.set(cacheKey, pending)
  }
  return pending
}

async function publicKey(config: RenegadeIdConfig): Promise<KeyLike> {
  const { createPublicKey } = await import('node:crypto')
  const { importSPKI } = await import('jose')
  const spki = createPublicKey(config.privateKeyPem)
    .export({ type: 'spki', format: 'pem' })
    .toString()
  return importSPKI(spki, 'RS256')
}

/** JWKS publication shape: current key plus any previous keys in the rotation window. */
export async function renegadeIdJwks(config: RenegadeIdConfig) {
  const jwk = await exportJWK(await publicKey(config))
  const previous = (config.previousPublicKeys ?? []).map(({ kid, jwk: prev }) => ({
    kty: 'RSA',
    kid,
    n: prev.n,
    e: prev.e,
    alg: 'RS256',
    use: 'sig',
  }))
  return {
    keys: [
      {
        kty: 'RSA',
        kid: config.keyId,
        n: jwk.n,
        e: jwk.e,
        alg: 'RS256',
        use: 'sig',
      },
      ...previous,
    ],
  }
}

/** Picks the local verification key by the token's `kid`: current key, else a previous key. */
async function verificationKey(config: RenegadeIdConfig, token: string): Promise<KeyLike> {
  let kid: string | undefined
  try {
    kid = decodeProtectedHeader(token).kid
  } catch {
    kid = undefined
  }
  if (!kid || kid === config.keyId) return publicKey(config)
  const previous = (config.previousPublicKeys ?? []).find((entry) => entry.kid === kid)
  if (!previous) return publicKey(config) // unknown kid: current key will (correctly) fail verify
  return (await importJWK({ ...previous.jwk, alg: 'RS256', use: 'sig' }, 'RS256')) as KeyLike
}

export function renegadeIdSubject(config: RenegadeIdConfig, handle: string): string {
  return `${config.appUrl}/id/${handle}`
}

const relId = (value: unknown): string =>
  typeof value === 'string'
    ? value
    : String((value as { id?: string } | null | undefined)?.id ?? '')

async function audit(
  store: IdentityStore,
  memberId: string | undefined,
  event: string,
  details: Record<string, unknown> = {},
): Promise<void> {
  await store.create({
    collection: 'identity-audit-events',
    overrideAccess: true,
    data: { ...(memberId ? { member: memberId } : {}), event, details },
  })
}

async function memberHandle(store: IdentityStore, memberId: string): Promise<string | null> {
  const profiles = await store.find({
    collection: 'profiles',
    where: { member: { equals: memberId } },
    limit: 1,
    overrideAccess: true,
  })
  const handle = profiles.docs[0]?.handle
  return typeof handle === 'string' && handle ? handle : null
}

export async function findRenegadeIdEnrollment(store: IdentityStore, memberId: string) {
  const found = await store.find({
    collection: 'linked-identities',
    where: {
      and: [
        { member: { equals: memberId } },
        { providerKey: { equals: RENEGADE_ID_PROVIDER_KEY } },
      ],
    },
    limit: 1,
    overrideAccess: true,
  })
  return found.docs[0] ?? null
}

/** Current enrollment generation; legacy rows without one are generation 1. */
export function enrollmentGeneration(enrollment: Record<string, unknown>): number {
  const metadata = enrollment.metadata as { generation?: unknown } | null | undefined
  return typeof metadata?.generation === 'number' && metadata.generation >= 1
    ? Math.floor(metadata.generation)
    : 1
}

function enrollmentScopes(enrollment: Record<string, unknown>): string[] {
  const metadata = enrollment.metadata as { scopes?: unknown } | null | undefined
  return Array.isArray(metadata?.scopes)
    ? metadata.scopes.filter((scope): scope is string => typeof scope === 'string')
    : [...RENEGADE_ID_DEFAULT_SCOPES]
}

function enrollmentActive(
  enrollment: Record<string, unknown> | null,
  now: Date,
): RenegadeIdRefusal | null {
  if (!enrollment) return { ok: false, reason: 'not_enrolled' }
  if (enrollment.revokedAt) return { ok: false, reason: 'enrollment_revoked' }
  if (enrollment.expiresAt && new Date(String(enrollment.expiresAt)).getTime() <= now.getTime())
    return { ok: false, reason: 'enrollment_expired' }
  return null
}

export async function enrollRenegadeId(
  store: IdentityStore,
  config: RenegadeIdConfig,
  memberId: string,
  requestedScopes?: readonly string[],
  now = new Date(),
): Promise<
  | { ok: true; subject: string; handle: string; scopes: string[]; generation: number }
  | { ok: false; reason: 'profile_not_found' | 'insufficient_scope' }
> {
  const scopes = [
    ...new Set(requestedScopes?.length ? requestedScopes : RENEGADE_ID_DEFAULT_SCOPES),
  ]
  // Scope allowlist: enrollment may never grant a scope outside it.
  if (scopes.some((scope) => !(RENEGADE_ID_ALLOWED_SCOPES as readonly string[]).includes(scope)))
    return { ok: false, reason: 'insufficient_scope' }
  const handle = await memberHandle(store, memberId)
  if (!handle) return { ok: false, reason: 'profile_not_found' }
  const subject = renegadeIdSubject(config, handle)
  const existing = await findRenegadeIdEnrollment(store, memberId)
  let generation = 1
  if (existing) {
    // (providerKey, externalSubject) is unique: the row is tombstoned on
    // revoke, never deleted. Re-enrollment after a revoke increments the
    // generation so assertions from the prior generation stay dead.
    generation = existing.revokedAt
      ? enrollmentGeneration(existing) + 1
      : enrollmentGeneration(existing)
    await store.update({
      collection: 'linked-identities',
      id: String(existing.id),
      data: {
        verifiedAt: now.toISOString(),
        revokedAt: null,
        metadata: {
          ...(existing.metadata as Record<string, unknown> | null),
          scopes,
          generation,
        },
      },
      overrideAccess: true,
    })
  } else {
    await store.create({
      collection: 'linked-identities',
      overrideAccess: true,
      data: {
        member: memberId,
        kind: 'oauth',
        providerKey: RENEGADE_ID_PROVIDER_KEY,
        externalSubject: subject,
        verifiedAt: now.toISOString(),
        metadata: { scopes, generation },
      },
    })
  }
  await audit(store, memberId, 'renegade-id.enrolled', { subject, scopes, generation })
  return { ok: true, subject, handle, scopes, generation }
}

export async function revokeRenegadeId(
  store: IdentityStore,
  memberId: string,
  now = new Date(),
): Promise<{ ok: true } | { ok: false; reason: 'not_enrolled' }> {
  const enrollment = await findRenegadeIdEnrollment(store, memberId)
  if (!enrollment) return { ok: false, reason: 'not_enrolled' }
  if (!enrollment.revokedAt) {
    await store.update({
      collection: 'linked-identities',
      id: String(enrollment.id),
      data: { revokedAt: now.toISOString() },
      overrideAccess: true,
    })
  }
  await audit(store, memberId, 'renegade-id.revoked', {
    subject: enrollment.externalSubject,
  })
  return { ok: true }
}

export async function issueAssertion(
  store: IdentityStore,
  config: RenegadeIdConfig,
  memberId: string,
  options: { nonce?: string; scopes?: readonly string[]; audience?: string; now?: Date } = {},
): Promise<{ ok: true; assertion: string; expiresAt: string } | RenegadeIdRefusal> {
  const now = options.now ?? new Date()
  const enrollment = await findRenegadeIdEnrollment(store, memberId)
  const refusal = enrollmentActive(enrollment, now)
  if (refusal) return refusal
  const granted = enrollmentScopes(enrollment!)
  const scopes = options.scopes ? options.scopes.filter((s) => granted.includes(s)) : granted
  const handle = await memberHandle(store, memberId)
  if (!handle) return { ok: false, reason: 'profile_not_found' }
  const generation = enrollmentGeneration(enrollment!)
  const expiresAt = new Date(now.getTime() + RENEGADE_ID_ASSERTION_TTL_SECONDS * 1000)
  const jwt = new SignJWT({
    handle,
    scopes,
    generation,
    ...(options.nonce ? { nonce: options.nonce } : {}),
  })
    .setProtectedHeader({ alg: 'RS256', kid: config.keyId })
    .setIssuer(config.appUrl)
    .setSubject(String(enrollment!.externalSubject))
    .setIssuedAt(Math.floor(now.getTime() / 1000))
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .setJti(randomUUID())
  if (options.audience) jwt.setAudience(options.audience)
  const assertion = await jwt.sign(await privateKey(config))
  await audit(store, memberId, 'renegade-id.assertion_issued', {
    subject: enrollment!.externalSubject,
    scopes,
    generation,
    ...(options.audience ? { audience: options.audience } : {}),
    nonceBound: Boolean(options.nonce),
  })
  return { ok: true, assertion, expiresAt: expiresAt.toISOString() }
}

// --- Challenge nonces (short-lived signed tokens; see header note) ---

const consumedNonceIds = new Set<string>()

export async function issueChallengeNonce(
  config: RenegadeIdConfig,
  memberId: string,
  now = new Date(),
): Promise<{ nonce: string; expiresAt: string }> {
  const expiresAt = new Date(now.getTime() + RENEGADE_ID_CHALLENGE_TTL_SECONDS * 1000)
  const nonce = await new SignJWT({ purpose: 'renegade-id-challenge', memberId })
    .setProtectedHeader({ alg: 'RS256', kid: config.keyId })
    .setIssuer(config.appUrl)
    .setIssuedAt(Math.floor(now.getTime() / 1000))
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .setJti(randomUUID())
    .sign(await privateKey(config))
  return { nonce, expiresAt: expiresAt.toISOString() }
}

/** Verifies a challenge nonce and burns it (single-use within this process). */
export async function consumeChallengeNonce(
  config: RenegadeIdConfig,
  nonce: string,
  memberId?: string,
): Promise<boolean> {
  try {
    const { payload } = await jwtVerify(nonce, await publicKey(config), {
      issuer: config.appUrl,
      algorithms: ['RS256'],
    })
    if (payload.purpose !== 'renegade-id-challenge' || !payload.jti) return false
    if (memberId && payload.memberId !== memberId) return false
    if (consumedNonceIds.has(payload.jti)) return false
    consumedNonceIds.add(payload.jti)
    return true
  } catch {
    return false
  }
}

// --- Assertion jti replay guard (in-process, bounded; see header note) ---

const CONSUMED_ASSERTION_JTI_LIMIT = 10_000
const consumedAssertionJtis = new Map<string, number>()

function consumeAssertionJti(jti: string, expiresAtMs: number, now: Date): boolean {
  const nowMs = now.getTime()
  for (const [key, expiry] of consumedAssertionJtis) {
    if (expiry <= nowMs) consumedAssertionJtis.delete(key)
  }
  if (consumedAssertionJtis.has(jti)) return false
  if (consumedAssertionJtis.size >= CONSUMED_ASSERTION_JTI_LIMIT) {
    const oldest = consumedAssertionJtis.keys().next().value
    if (oldest) consumedAssertionJtis.delete(oldest)
  }
  consumedAssertionJtis.set(jti, expiresAtMs)
  return true
}

/** Test seam: clears the in-process jti replay guard. */
export function resetConsumedAssertionJtis(): void {
  consumedAssertionJtis.clear()
}

export async function verifyAssertion(
  store: IdentityStore,
  config: RenegadeIdConfig,
  token: string,
  options: {
    requiredScope?: string
    expectedNonce?: string
    expectedAudience?: string
    now?: Date
  } = {},
): Promise<VerifiedRenegadeId | RenegadeIdRefusal> {
  const now = options.now ?? new Date()
  let claims: Record<string, unknown>
  try {
    // Audience is enforced only when the token carries one: assertions
    // without `aud` from the original local slice keep working locally.
    let aud: string | undefined
    try {
      const peeked = decodeJwt(token)
      aud = Array.isArray(peeked.aud) ? peeked.aud[0] : peeked.aud
    } catch {
      aud = undefined
    }
    const { payload } = await jwtVerify(token, await verificationKey(config, token), {
      issuer: config.appUrl,
      algorithms: ['RS256'],
      currentDate: now,
      ...(aud && options.expectedAudience ? { audience: options.expectedAudience } : {}),
    })
    claims = payload as Record<string, unknown>
    if (aud && options.expectedAudience && aud !== options.expectedAudience)
      return { ok: false, reason: 'audience_mismatch' }
  } catch (error) {
    const code = (error as { code?: string }).code
    return {
      ok: false,
      reason:
        code === 'ERR_JWT_EXPIRED'
          ? 'expired_assertion'
          : code === 'ERR_JWT_CLAIM_VALIDATION_FAILED'
            ? 'audience_mismatch'
            : 'invalid_assertion',
    }
  }
  if (options.expectedNonce !== undefined && claims.nonce !== options.expectedNonce)
    return { ok: false, reason: 'nonce_mismatch' }
  const scopes = Array.isArray(claims.scopes)
    ? claims.scopes.filter((s): s is string => typeof s === 'string')
    : []
  if (options.requiredScope && !scopes.includes(options.requiredScope))
    return { ok: false, reason: 'insufficient_scope' }
  // The signature alone is never enough: the enrollment row is consulted
  // on every verification so a revoke takes effect immediately.
  const found = await store.find({
    collection: 'linked-identities',
    where: {
      and: [
        { providerKey: { equals: RENEGADE_ID_PROVIDER_KEY } },
        { externalSubject: { equals: String(claims.sub ?? '') } },
      ],
    },
    limit: 1,
    overrideAccess: true,
  })
  const enrollment = found.docs[0] ?? null
  const refusal = enrollmentActive(enrollment, now)
  if (refusal) return refusal
  // Generation pin: an assertion from before a revoke/re-enroll cycle
  // carries the old generation and must never verify again.
  if (claims.generation !== enrollmentGeneration(enrollment!))
    return { ok: false, reason: 'generation_mismatch' }
  const memberId = relId(enrollment!.member)
  // Member status at verify: a suspended/deactivated/deleted member's
  // assertions stop verifying even while the enrollment row is active
  // (mirrors walletCredentialActive in wallet-link.ts).
  const member = await store
    .findByID({ collection: 'members', id: memberId, overrideAccess: true })
    .catch(() => null)
  if (!member || !memberMayAuthenticate(member as Record<string, unknown>))
    return { ok: false, reason: 'member_not_active' }
  // Single-presentation: burn the jti only on a fully successful verify.
  const jti = typeof claims.jti === 'string' ? claims.jti : ''
  if (!jti) return { ok: false, reason: 'invalid_assertion' }
  const expiresAtMs = typeof claims.exp === 'number' ? claims.exp * 1000 : now.getTime()
  if (!consumeAssertionJti(jti, expiresAtMs, now))
    return { ok: false, reason: 'assertion_replayed' }
  await audit(store, memberId, 'renegade-id.assertion_verified', {
    subject: claims.sub,
    scopes,
  })
  return {
    ok: true,
    memberId,
    subject: String(claims.sub),
    handle: String(claims.handle ?? ''),
    scopes,
  }
}

// --- Cross-install seam: trusted issuers + live status + remote verify ---

export type RenegadeIdTrustedIssuer = {
  id: string
  issuer: string
  audience: string
  allowedScopes: string[]
  status: string
}

export async function findTrustedIssuer(
  store: IdentityStore,
  issuer: string,
): Promise<RenegadeIdTrustedIssuer | null> {
  const found = await store.find({
    collection: 'renegade-id-trusted-issuers',
    where: { issuer: { equals: issuer } },
    limit: 1,
    overrideAccess: true,
  })
  const doc = found.docs[0]
  if (!doc) return null
  return {
    id: String(doc.id),
    issuer: String(doc.issuer ?? ''),
    audience: String(doc.audience ?? ''),
    allowedScopes: Array.isArray(doc.allowedScopes)
      ? doc.allowedScopes.filter((s): s is string => typeof s === 'string')
      : [],
    status: String(doc.status ?? 'active'),
  }
}

export type RenegadeIdEnrollmentStatus = {
  status: 'active' | 'revoked' | 'unknown'
  generation: number | null
}

/**
 * The status view behind `GET /api/renegade-id/status`. Deliberately
 * minimal: the subject is already a public identifier (it is the `sub`
 * of every assertion the member presents), and the answer is only
 * active/revoked/unknown plus the current generation integer — no
 * member id, handle, email, or timestamps leak through it.
 */
export async function getRenegadeIdEnrollmentStatus(
  store: IdentityStore,
  subject: string,
  now = new Date(),
): Promise<RenegadeIdEnrollmentStatus> {
  const found = await store.find({
    collection: 'linked-identities',
    where: {
      and: [
        { providerKey: { equals: RENEGADE_ID_PROVIDER_KEY } },
        { externalSubject: { equals: subject } },
      ],
    },
    limit: 1,
    overrideAccess: true,
  })
  const enrollment = found.docs[0] ?? null
  if (!enrollment) return { status: 'unknown', generation: null }
  if (enrollmentActive(enrollment, now)) return { status: 'revoked', generation: null }
  return { status: 'active', generation: enrollmentGeneration(enrollment) }
}

export type RenegadeIdRemoteFetcher = (url: string) => Promise<{
  ok: boolean
  status: number
  json: () => Promise<unknown>
}>

const defaultRemoteFetcher: RenegadeIdRemoteFetcher = async (url) => {
  const response = await safeFetch(url, {}, { maxRedirects: 0 })
  return response
}

export type VerifiedRemoteRenegadeId = {
  ok: true
  issuer: string
  subject: string
  handle: string
  scopes: string[]
  generation: number
}

/**
 * Verifies an assertion issued by a TRUSTED remote install:
 * 1. a `renegade-id-trusted-issuers` record for `issuer` must be active;
 * 2. the signature must verify against the issuer's published JWKS
 *    (fetched fresh through the external boundary), with `iss` and
 *    `aud` pinned — `aud` must equal the trust record's audience (this
 *    install's origin);
 * 3. token scopes must be a subset of the trust record's allowed scopes;
 * 4. a LIVE status check against the issuer must report the enrollment
 *    active at the token's generation — a revoke (or re-enroll) on the
 *    issuer side refuses here immediately.
 * No local member or linked-identity row is created: this is a verdict,
 * not a provisioning path.
 */
export async function verifyRemoteAssertion(
  store: IdentityStore,
  _localConfig: RenegadeIdConfig,
  input: { issuer: string; audience: string },
  token: string,
  options: { fetcher?: RenegadeIdRemoteFetcher; now?: Date } = {},
): Promise<VerifiedRemoteRenegadeId | RenegadeIdRefusal> {
  const now = options.now ?? new Date()
  const fetcher = options.fetcher ?? defaultRemoteFetcher
  const issuer = input.issuer.replace(/\/+$/, '')
  const trust = await findTrustedIssuer(store, issuer)
  if (!trust) return { ok: false, reason: 'issuer_not_trusted' }
  if (trust.status !== 'active') return { ok: false, reason: 'trust_disabled' }
  if (trust.audience !== input.audience) return { ok: false, reason: 'audience_mismatch' }

  let claims: Record<string, unknown>
  try {
    const jwksResponse = await fetcher(`${issuer}/api/renegade-id/keys`)
    if (!jwksResponse.ok) return { ok: false, reason: 'invalid_assertion' }
    const jwks = (await jwksResponse.json()) as { keys: JWK[] }
    const { payload } = await jwtVerify(token, createLocalJWKSet(jwks), {
      issuer,
      audience: input.audience,
      algorithms: ['RS256'],
      currentDate: now,
    })
    claims = payload as Record<string, unknown>
  } catch (error) {
    const code = (error as { code?: string }).code
    return {
      ok: false,
      reason:
        code === 'ERR_JWT_EXPIRED'
          ? 'expired_assertion'
          : code === 'ERR_JWT_CLAIM_VALIDATION_FAILED'
            ? 'audience_mismatch'
            : 'invalid_assertion',
    }
  }
  const scopes = Array.isArray(claims.scopes)
    ? claims.scopes.filter((s): s is string => typeof s === 'string')
    : []
  if (
    scopes.some(
      (scope) =>
        !trust.allowedScopes.includes(scope) ||
        !(RENEGADE_ID_ALLOWED_SCOPES as readonly string[]).includes(scope),
    )
  )
    return { ok: false, reason: 'insufficient_scope' }
  const generation = typeof claims.generation === 'number' ? claims.generation : null
  if (generation === null) return { ok: false, reason: 'generation_mismatch' }

  // Live status check against the issuer (server-to-server).
  try {
    const statusUrl = `${issuer}/api/renegade-id/status?sub=${encodeURIComponent(String(claims.sub ?? ''))}`
    const statusResponse = await fetcher(statusUrl)
    if (!statusResponse.ok) return { ok: false, reason: 'invalid_assertion' }
    const status = (await statusResponse.json()) as RenegadeIdEnrollmentStatus
    if (status.status === 'revoked') return { ok: false, reason: 'enrollment_revoked' }
    if (status.status !== 'active') return { ok: false, reason: 'not_enrolled' }
    if (status.generation !== generation) return { ok: false, reason: 'generation_mismatch' }
  } catch {
    return { ok: false, reason: 'invalid_assertion' }
  }
  await audit(store, undefined, 'renegade-id.remote_assertion_verified', {
    issuer,
    subject: claims.sub,
    scopes,
    generation,
  })
  return {
    ok: true,
    issuer,
    subject: String(claims.sub),
    handle: String(claims.handle ?? ''),
    scopes,
    generation,
  }
}
