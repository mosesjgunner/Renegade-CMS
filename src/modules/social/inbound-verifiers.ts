import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

/**
 * SOI-02 — provider webhook verification (charter §7 SOI-02, CONTRACTS
 * §2, THREAT-MODEL standing invariants).
 *
 * Verification is exact-provider-algorithm and timing-safe, and it
 * always runs over the RAW bounded bytes, before any parsing or
 * trust. A verifier never sees a parsed body for its decision, and no
 * secret is ever logged, returned, or stored on the envelope — only
 * the method and a non-secret key identifier are recorded as
 * provenance.
 *
 * Q3 (decided by the owner, 2026-12-17): HYBRID Meta posture. The
 * Meta verifier below serves installs that registered their OWN Meta
 * app (the app secret lives in the account's credential envelope);
 * polling is the universal baseline and a Renegade-operated relay is
 * deliberately NOT built (hosted-only, later, under the Tech Provider
 * model). Nothing in this module assumes a shared Renegade app.
 */

export type WebhookHeaderMap = Record<string, string | undefined>

export type WebhookVerification = { ok: true; method: string } | { ok: false; reason: string }

export type WebhookChallenge = { status: number; body: string; contentType: string }

export type WebhookEventUnit = {
  /** Seed material for the stable provider event key (hashed by the ingest service). */
  keySeed: unknown
  /** Provider event type/version label, e.g. `meta.feed` or `telegram.update`. */
  eventType: string
  /** Remote account ID the unit claims, when the payload carries one. */
  remoteAccountId: string | null
  /** Remote object the event is about, when grounded in the payload. */
  remoteObjectId?: string
  /** Provider-side event time (ISO), when the payload carries one. */
  remoteAt?: string
  /** The unit's own payload slice (bounded again at persistence). */
  payload: unknown
}

export interface SocialWebhookVerifier {
  /** Networks this verifier serves. */
  networks: readonly string[]
  /** Credential-envelope field holding this verifier's secret. */
  secretField: string
  verify(input: { rawBody: Buffer; headers: WebhookHeaderMap; secret: string }): WebhookVerification
  /** Documented subscription-validation handshake only (e.g. Meta's hub.challenge). */
  challenge?(input: {
    query: URLSearchParams
    secret: string
    verifyToken?: string
  }): WebhookChallenge | null
  /** Split a VERIFIED, parsed payload into per-account event units. */
  eventUnits(payload: unknown): WebhookEventUnit[]
}

const safeEqual = (a: string, b: string): boolean => {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

export const hmacSha256Hex = (secret: string, rawBody: Buffer): string =>
  createHmac('sha256', secret).update(rawBody).digest('hex')

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Meta (Facebook Pages / Instagram / Threads): `X-Hub-Signature-256`
 * is `sha256=` + HMAC-SHA256 of the raw body under the app secret.
 * The subscription handshake echoes `hub.challenge` only when the
 * mode is `subscribe` and the verify token matches.
 */
export const metaWebhookVerifier: SocialWebhookVerifier = {
  networks: ['facebook', 'instagram', 'threads'],
  secretField: 'appSecret',
  verify({ rawBody, headers, secret }) {
    const header = headers['x-hub-signature-256']
    if (!header?.startsWith('sha256='))
      return { ok: false, reason: 'Missing or malformed X-Hub-Signature-256 header.' }
    const expected = hmacSha256Hex(secret, rawBody)
    if (!safeEqual(header.slice('sha256='.length).toLowerCase(), expected))
      return { ok: false, reason: 'Meta signature does not match the raw body.' }
    return { ok: true, method: 'meta-hmac-sha256' }
  },
  challenge({ query, secret, verifyToken }) {
    const mode = query.get('hub.mode')
    const token = query.get('hub.verify_token')
    const challenge = query.get('hub.challenge')
    if (mode !== 'subscribe' || !token || !challenge) return null
    const expected = verifyToken ?? secret
    if (!safeEqual(token, expected))
      return { status: 403, body: 'Verify token mismatch.', contentType: 'text/plain' }
    return { status: 200, body: challenge, contentType: 'text/plain' }
  },
  eventUnits(payload) {
    if (!isRecord(payload) || !Array.isArray(payload.entry)) return []
    const object = typeof payload.object === 'string' ? payload.object : 'unknown'
    return payload.entry.filter(isRecord).map((entry) => ({
      keySeed: entry,
      eventType: `meta.${object}`,
      remoteAccountId: typeof entry.id === 'string' ? entry.id : null,
      remoteAt:
        typeof entry.time === 'number' ? new Date(entry.time * 1000).toISOString() : undefined,
      payload: entry,
    }))
  },
}

/**
 * WhatsApp (Cloud API): the signature and subscription
 * handshake are Meta's — the same `X-Hub-Signature-256` HMAC
 * under the install's own app secret (Q3 hybrid posture). What
 * differs is the unit split: a WhatsApp delivery fans out per
 * `messages` change, and each unit binds to the phone-number
 * id in its `metadata` — the identity the connection is keyed
 * on — so a delivery naming another number of the same WABA
 * quarantines instead of projecting onto this account.
 */
export const whatsappWebhookVerifier: SocialWebhookVerifier = {
  networks: ['whatsapp'],
  secretField: 'appSecret',
  verify: (input) => metaWebhookVerifier.verify(input),
  challenge: (input) => metaWebhookVerifier.challenge?.(input) ?? null,
  eventUnits(payload) {
    if (!isRecord(payload) || !Array.isArray(payload.entry)) return []
    const units: WebhookEventUnit[] = []
    for (const entry of payload.entry.filter(isRecord)) {
      const changes = Array.isArray(entry.changes) ? entry.changes.filter(isRecord) : []
      for (const change of changes) {
        if (change.field !== 'messages') continue
        const value = isRecord(change.value) ? change.value : {}
        const metadata = isRecord(value.metadata) ? value.metadata : {}
        const messages = Array.isArray(value.messages) ? value.messages.filter(isRecord) : []
        const first = messages[0]
        const timestamp =
          first && typeof first.timestamp === 'string' ? Number(first.timestamp) : NaN
        units.push({
          keySeed: change,
          eventType: 'whatsapp.messages',
          remoteAccountId:
            typeof metadata.phone_number_id === 'string' ? metadata.phone_number_id : null,
          remoteObjectId: first && typeof first.id === 'string' ? first.id : undefined,
          remoteAt: Number.isFinite(timestamp)
            ? new Date(timestamp * 1000).toISOString()
            : undefined,
          payload: change,
        })
      }
    }
    return units
  },
}

/**
 * Telegram: the secret token set at `setWebhook` time returns in the
 * `X-Telegram-Bot-Api-Secret-Token` header; the binding IS the
 * secret (an update carries no bot identity), so a match authenticates
 * the bot the install connected.
 */
export const telegramWebhookVerifier: SocialWebhookVerifier = {
  networks: ['telegram'],
  secretField: 'webhookSecret',
  verify({ headers, secret }) {
    const header = headers['x-telegram-bot-api-secret-token']
    if (!header) return { ok: false, reason: 'Missing Telegram secret-token header.' }
    if (!safeEqual(header, secret))
      return { ok: false, reason: 'Telegram secret token does not match.' }
    return { ok: true, method: 'telegram-secret-token' }
  },
  eventUnits(payload) {
    if (!isRecord(payload)) return []
    return [
      {
        keySeed: { update_id: payload.update_id ?? payload },
        eventType: 'telegram.update',
        remoteAccountId: null,
        payload,
      },
    ]
  },
}

/**
 * Generic HMAC-SHA256 (`X-Renegade-Signature: sha256=<hex>`) for
 * providers and harnesses that sign with the install's shared webhook
 * secret. It is a transport primitive, not a claim that any specific
 * network uses it.
 */
export const genericHmacVerifier: SocialWebhookVerifier = {
  networks: [],
  secretField: 'webhookSecret',
  verify({ rawBody, headers, secret }) {
    const header = headers['x-renegade-signature']
    if (!header?.startsWith('sha256='))
      return { ok: false, reason: 'Missing or malformed X-Renegade-Signature header.' }
    const expected = hmacSha256Hex(secret, rawBody)
    if (!safeEqual(header.slice('sha256='.length).toLowerCase(), expected))
      return { ok: false, reason: 'Signature does not match the raw body.' }
    return { ok: true, method: 'generic-hmac-sha256' }
  },
  eventUnits(payload) {
    return [{ keySeed: payload, eventType: 'generic.webhook', remoteAccountId: null, payload }]
  },
}

const verifiers: SocialWebhookVerifier[] = [
  metaWebhookVerifier,
  telegramWebhookVerifier,
  whatsappWebhookVerifier,
]

export const webhookVerifierFor = (network: string): SocialWebhookVerifier | null =>
  verifiers.find((verifier) => verifier.networks.includes(network)) ?? null

/** Canonical JSON: object keys sorted at every depth, so the same event hashes identically regardless of key order. */
export const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (isRecord(value))
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

/** Stable normalized hash for a provider event unit (CONTRACTS §2 dedupe layer one). */
export const providerEventKey = (network: string, unit: WebhookEventUnit): string => {
  const digest = createHash('sha256').update(canonicalJson(unit.keySeed)).digest('hex')
  return `${network}:${digest}`
}
