import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomUUID,
  sign,
  verify,
} from 'node:crypto'
import type { Payload } from 'payload'
import { safeFetch } from '../core/external-boundary'
import { isConfiguredLocalPeer } from './local-peer'
import { queueJobGuarded } from '../operations/job-admission'

/**
 * RC3-22 (#70) — Renegade-to-Renegade syndication, bounded E1 slice.
 *
 * Two installs whose operators know each other establish trust out of
 * band: each creates a `renegade-peer-links` record holding the peer's
 * origin and RSA public key, bound to exactly one local site. There is
 * no directory, no discovery, no phone-home, and no required service —
 * an install only ever talks to origins its operator typed in.
 *
 * A sender signs each envelope with its env-held private key
 * (RENEGADE_LINK_PRIVATE_KEY_PEM; private keys never enter Payload).
 * The receiver verifies the signature against the stored peer key,
 * requires the link to be active, and only then writes — onto the
 * link's site, nowhere else. Revoking a link rejects further
 * deliveries and withdraws everything it previously delivered.
 */

type PayloadLike = Payload

/**
 * RC4-12 (#70): protocol v2. v1 envelopes are NOT accepted: a v1
 * envelope carries no delivery id, no sequence, and no recipient
 * binding, so it cannot be replay-checked — accepting it would keep
 * exactly the resurrection/replay holes v2 closes. This is a deliberate
 * breaking change; both installs of a link must run v2.
 */
export const RENEGADE_LINK_PROTOCOL = 'renegade-link/2'
export const RENEGADE_LINK_PATH = '/api/network/renegade/syndicate'
const SIGNATURE_WINDOW_MS = 5 * 60_000
export const MAX_VIA_LENGTH = 3
const MAX_TITLE_LENGTH = 300
const MAX_BODY_LENGTH = 50_000
const MAX_ITEM_ID_LENGTH = 200

export type SyndicationItem = {
  id: string
  kind: 'post'
  title: string
  body: string
  sourceUrl?: string
}

export type SyndicationEnvelope = {
  protocol: typeof RENEGADE_LINK_PROTOCOL
  kind: 'item' | 'withdraw'
  sourceOrigin: string
  /** RC4-12: the install this envelope is addressed to. Bound into the signature. */
  recipientOrigin: string
  /** RC4-12: unique per delivery attempt; a duplicate is a replay. */
  deliveryId: string
  /** RC4-12: per link+item monotonic sequence, tracked by the sender. */
  sequence: number
  /** RC4-12: origin chain, first entry = true origin. */
  via: string[]
  item: SyndicationItem
}

export class SyndicationRejection extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'SyndicationRejection'
  }
}

const reject = (status: number, message: string): never => {
  throw new SyndicationRejection(status, message)
}

export function normalizePeerOrigin(value: unknown): string {
  if (typeof value !== 'string' || !value)
    throw new SyndicationRejection(400, 'Peer origin is required.')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return reject(400, 'Peer origin must be a URL.')
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new SyndicationRejection(
      400,
      'Peer origin must be a bare HTTPS origin without credentials.',
    )
  return url.origin
}

export function validateSyndicationItem(value: unknown, sourceOrigin: string): SyndicationItem {
  if (!value || typeof value !== 'object')
    throw new SyndicationRejection(400, 'Syndication item is required.')
  const item = value as Record<string, unknown>
  if (typeof item.id !== 'string' || !item.id || item.id.length > MAX_ITEM_ID_LENGTH)
    throw new SyndicationRejection(400, 'Syndication item id is invalid.')
  if (item.kind !== 'post')
    throw new SyndicationRejection(400, 'Only post syndication is supported.')
  if (typeof item.title !== 'string' || !item.title || item.title.length > MAX_TITLE_LENGTH)
    throw new SyndicationRejection(400, 'Syndication item title is invalid.')
  if (typeof item.body !== 'string' || !item.body || item.body.length > MAX_BODY_LENGTH)
    throw new SyndicationRejection(400, 'Syndication item body is invalid.')
  let sourceUrl: string | undefined
  if (item.sourceUrl !== undefined && item.sourceUrl !== null && item.sourceUrl !== '') {
    if (typeof item.sourceUrl !== 'string')
      throw new SyndicationRejection(400, 'Syndication item sourceUrl is invalid.')
    let parsed: URL
    try {
      parsed = new URL(item.sourceUrl)
    } catch {
      return reject(400, 'Syndication item sourceUrl must be a URL.')
    }
    // A peer may only cite URLs on its own origin; foreign URLs are how
    // syndicated content would smuggle in someone else's authority.
    if (parsed.origin !== sourceOrigin)
      throw new SyndicationRejection(
        400,
        'Syndication item sourceUrl must be on the source origin.',
      )
    sourceUrl = parsed.toString()
  }
  return {
    id: item.id as string,
    kind: 'post',
    title: item.title as string,
    body: item.body as string,
    ...(sourceUrl ? { sourceUrl } : {}),
  }
}

export function parseSyndicationEnvelope(rawBody: string): SyndicationEnvelope {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawBody)
  } catch {
    return reject(400, 'Syndication envelope must be JSON.')
  }
  if (!parsed || typeof parsed !== 'object')
    throw new SyndicationRejection(400, 'Syndication envelope is required.')
  const envelope = parsed as Record<string, unknown>
  if (envelope.protocol !== RENEGADE_LINK_PROTOCOL)
    throw new SyndicationRejection(400, 'Unsupported syndication protocol.')
  if (envelope.kind !== 'item' && envelope.kind !== 'withdraw')
    throw new SyndicationRejection(400, 'Unsupported syndication kind.')
  const sourceOrigin = normalizePeerOrigin(envelope.sourceOrigin)
  const recipientOrigin = normalizePeerOrigin(envelope.recipientOrigin)
  if (
    typeof envelope.deliveryId !== 'string' ||
    !envelope.deliveryId ||
    envelope.deliveryId.length > 64
  )
    throw new SyndicationRejection(400, 'Syndication deliveryId is invalid.')
  if (
    typeof envelope.sequence !== 'number' ||
    !Number.isInteger(envelope.sequence) ||
    envelope.sequence < 1
  )
    throw new SyndicationRejection(400, 'Syndication sequence is invalid.')
  if (!Array.isArray(envelope.via) || envelope.via.some((entry) => typeof entry !== 'string'))
    throw new SyndicationRejection(400, 'Syndication via chain is invalid.')
  const via = (envelope.via as string[]).map((entry) => normalizePeerOrigin(entry))
  if (via.length === 0 || via[0] !== sourceOrigin)
    throw new SyndicationRejection(400, 'Syndication via chain must start at the source origin.')
  const item = validateSyndicationItem(envelope.item, sourceOrigin)
  return {
    protocol: RENEGADE_LINK_PROTOCOL,
    kind: envelope.kind,
    sourceOrigin,
    recipientOrigin,
    deliveryId: envelope.deliveryId,
    sequence: envelope.sequence,
    via,
    item,
  }
}

/**
 * RC4-12: the signing string binds protocol version, RECIPIENT origin,
 * date, and body hash — an envelope captured for one install cannot be
 * replayed at another install that happens to trust the same key.
 */
const signingString = (recipientOrigin: string, date: string, rawBody: string) =>
  `${RENEGADE_LINK_PROTOCOL}\n${recipientOrigin}\n${date}\n${createHash('sha256').update(rawBody).digest('hex')}`

export function signSyndicationRequest(
  privateKeyPem: string,
  rawBody: string,
  recipientOrigin: string,
  date = new Date(),
) {
  const dateHeader = date.toISOString()
  const signature = sign(
    'RSA-SHA256',
    Buffer.from(signingString(recipientOrigin, dateHeader, rawBody)),
    createPrivateKey(privateKeyPem),
  ).toString('base64')
  return { date: dateHeader, signature }
}

export function verifySyndicationRequest(
  publicKeyPem: string,
  input: { rawBody: string; date: string; signature: string; recipientOrigin: string },
  now = new Date(),
): boolean {
  const signedAt = Date.parse(input.date)
  if (!Number.isFinite(signedAt) || Math.abs(now.getTime() - signedAt) > SIGNATURE_WINDOW_MS)
    return false
  try {
    return verify(
      'RSA-SHA256',
      Buffer.from(signingString(input.recipientOrigin, input.date, input.rawBody)),
      createPublicKey(publicKeyPem),
      Buffer.from(input.signature, 'base64'),
    )
  } catch {
    return false
  }
}

/** RC4-12 (#70): the sender-side key id, from env, defaulting to the legacy single key. */
export const senderKeyId = () => process.env.RENEGADE_LINK_KEY_ID?.trim() || 'legacy'

export type PeerPublicKeyEntry = {
  keyId: string
  publicKeyPem: string
  status: 'active' | 'retiring' | 'retired'
}

/**
 * RC4-12 (#70): key rotation. The legacy single `peerPublicKey` field is
 * treated as keyId 'legacy'; `peerPublicKeys` entries add rotation keys.
 * The receiver accepts 'active' and 'retiring' keys and refuses
 * 'retired' ones, so an old key verifies during the overlap window and
 * stops verifying the moment the operator retires it.
 */
export function peerKeysFor(link: {
  peerPublicKey: string
  peerPublicKeys?: PeerPublicKeyEntry[] | null
}): PeerPublicKeyEntry[] {
  const entries: PeerPublicKeyEntry[] = [
    { keyId: 'legacy', publicKeyPem: link.peerPublicKey, status: 'active' },
  ]
  for (const entry of link.peerPublicKeys ?? []) {
    if (!entry?.keyId || !entry?.publicKeyPem) continue
    const existing = entries.findIndex((candidate) => candidate.keyId === entry.keyId)
    const normalized: PeerPublicKeyEntry = {
      keyId: entry.keyId,
      publicKeyPem: entry.publicKeyPem,
      status: entry.status ?? 'active',
    }
    if (existing >= 0) entries[existing] = normalized
    else entries.push(normalized)
  }
  return entries
}

async function audit(
  payload: PayloadLike,
  action: string,
  subject: string,
  details: Record<string, unknown> = {},
) {
  try {
    await payload.create({
      collection: 'network-audit-events',
      data: { action, subject, details },
      overrideAccess: true,
    })
  } catch {
    // Audit must never turn a decided rejection into a 500; the outcome
    // of the delivery itself is already determined by the caller.
  }
}

type PeerLinkDoc = {
  id: string
  peerOrigin: string
  site: unknown
  peerPublicKey: string
  peerPublicKeys?: PeerPublicKeyEntry[] | null
  state: string
}

type SyndicatedItemDoc = {
  id: string
  state: string
  lastSequence?: number | null
  deliveryIds?: string[] | null
}

const relationId = (value: unknown): string =>
  typeof value === 'object' && value && 'id' in value
    ? String((value as { id: unknown }).id)
    : String(value)

export async function receiveSyndication(
  payload: PayloadLike,
  input: { headers: Headers; rawBody: string; expectedRecipientOrigin?: string },
): Promise<{ accepted: true; outcome: string }> {
  const claimedOrigin = input.headers.get('x-renegade-origin') ?? ''
  const date = input.headers.get('x-renegade-date') ?? ''
  const signature = input.headers.get('x-renegade-signature') ?? ''
  const keyId = input.headers.get('x-renegade-key-id') ?? 'legacy'
  if (!claimedOrigin || !date || !signature)
    throw new SyndicationRejection(401, 'Syndication delivery is not authenticated.')
  const envelope = parseSyndicationEnvelope(input.rawBody)
  if (envelope.sourceOrigin !== claimedOrigin)
    throw new SyndicationRejection(401, 'Syndication origin does not match the envelope.')
  const links = await payload.find({
    collection: 'renegade-peer-links',
    where: { peerOrigin: { equals: envelope.sourceOrigin } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const link = links.docs[0] as unknown as PeerLinkDoc | undefined
  if (!link) throw new SyndicationRejection(401, 'Syndication peer is not trusted by this install.')
  if (link.state !== 'active') {
    await audit(payload, 'renegade.delivery_rejected', link.peerOrigin, {
      reason: 'link-revoked',
      kind: envelope.kind,
      sourceItemId: envelope.item.id,
    })
    throw new SyndicationRejection(401, 'Syndication link has been revoked.')
  }
  // RC4-12: recipient binding. The envelope must be addressed to THIS
  // install; an envelope addressed elsewhere is rejected even when this
  // install trusts the signing key (replay-at-a-third-link defense).
  let ownOrigin: string
  try {
    ownOrigin = input.expectedRecipientOrigin
      ? normalizePeerOrigin(input.expectedRecipientOrigin)
      : await resolveInstallOrigin(payload)
  } catch {
    throw new SyndicationRejection(500, 'Install origin is not configured.')
  }
  if (envelope.recipientOrigin !== ownOrigin) {
    await audit(payload, 'renegade.delivery_rejected', link.peerOrigin, {
      reason: 'wrong-recipient',
      kind: envelope.kind,
      sourceItemId: envelope.item.id,
      recipientOrigin: envelope.recipientOrigin,
    })
    throw new SyndicationRejection(401, 'Syndication envelope is addressed to another install.')
  }
  // RC4-12: loop defense. Our own origin anywhere in the via chain, or
  // a chain longer than MAX_VIA_LENGTH, means the item is circling.
  if (envelope.via.includes(ownOrigin) || envelope.via.length > MAX_VIA_LENGTH) {
    await audit(payload, 'renegade.delivery_rejected', link.peerOrigin, {
      reason: 'loop',
      kind: envelope.kind,
      sourceItemId: envelope.item.id,
      via: envelope.via,
    })
    throw new SyndicationRejection(401, 'Syndication via chain loops or is too long.')
  }
  // RC4-12: key rotation — verify with the key the sender named, as long
  // as it is active or retiring on this link.
  const keyEntry = peerKeysFor(link).find((entry) => entry.keyId === keyId)
  if (!keyEntry || keyEntry.status === 'retired') {
    await audit(payload, 'renegade.delivery_rejected', link.peerOrigin, {
      reason: keyEntry ? 'key-retired' : 'key-unknown',
      kind: envelope.kind,
      sourceItemId: envelope.item.id,
      keyId,
    })
    throw new SyndicationRejection(401, 'Syndication signing key is not accepted.')
  }
  if (
    !verifySyndicationRequest(keyEntry.publicKeyPem, {
      rawBody: input.rawBody,
      date,
      signature,
      recipientOrigin: envelope.recipientOrigin,
    })
  ) {
    await audit(payload, 'renegade.delivery_rejected', link.peerOrigin, {
      reason: 'bad-signature',
      kind: envelope.kind,
      sourceItemId: envelope.item.id,
    })
    throw new SyndicationRejection(401, 'Syndication signature is invalid.')
  }

  const dedupeKey = `${link.peerOrigin}|${envelope.item.id}`
  const existing = await payload.find({
    collection: 'syndicated-items',
    where: { dedupeKey: { equals: dedupeKey } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const existingItem = existing.docs[0] as unknown as SyndicatedItemDoc | undefined

  // RC4-12: replay / ordering discipline. A duplicate deliveryId is a
  // replay; a sequence at or below the last seen sequence is stale —
  // including an old 'item' envelope replayed after a withdraw, which
  // must not resurrect the item. Only a strictly higher sequence moves
  // the item's state.
  const seenIds = existingItem?.deliveryIds ?? []
  if (existingItem && seenIds.includes(envelope.deliveryId)) {
    await audit(payload, 'renegade.delivery_rejected', link.peerOrigin, {
      reason: 'duplicate-delivery',
      kind: envelope.kind,
      sourceItemId: envelope.item.id,
      deliveryId: envelope.deliveryId,
    })
    throw new SyndicationRejection(409, 'Syndication delivery has already been received.')
  }
  if (existingItem && envelope.sequence <= (existingItem.lastSequence ?? 0)) {
    await audit(payload, 'renegade.delivery_rejected', link.peerOrigin, {
      reason: 'stale-sequence',
      kind: envelope.kind,
      sourceItemId: envelope.item.id,
      sequence: envelope.sequence,
      lastSequence: existingItem.lastSequence ?? 0,
    })
    throw new SyndicationRejection(409, 'Syndication sequence is not newer than the last seen.')
  }
  const receiptFields = {
    lastSequence: envelope.sequence,
    deliveryIds: [...seenIds, envelope.deliveryId].slice(-100),
    provenanceOrigin: envelope.via[0],
  }

  if (envelope.kind === 'withdraw') {
    if (existingItem) {
      if (existingItem.state !== 'withdrawn')
        await payload.update({
          collection: 'syndicated-items',
          id: existingItem.id,
          data: { state: 'withdrawn', ...receiptFields },
          overrideAccess: true,
        } as never)
      else
        await payload.update({
          collection: 'syndicated-items',
          id: existingItem.id,
          data: receiptFields,
          overrideAccess: true,
        } as never)
    } else {
      // Tombstone: a withdraw for an item we never held still records
      // its sequence, so a lower-sequence copy arriving later cannot
      // resurrect content the sender already retracted.
      await payload.create({
        collection: 'syndicated-items',
        data: {
          link: link.id,
          site: relationId(link.site),
          sourceItemId: envelope.item.id,
          dedupeKey,
          kind: envelope.item.kind,
          title: envelope.item.title,
          body: envelope.item.body,
          sourceUrl: envelope.item.sourceUrl ?? null,
          state: 'withdrawn',
          receivedAt: new Date().toISOString(),
          ...receiptFields,
        },
        overrideAccess: true,
      } as never)
    }
    await audit(payload, 'renegade.item_withdrawn', link.peerOrigin, {
      sourceItemId: envelope.item.id,
      found: Boolean(existingItem),
    })
    return { accepted: true, outcome: existingItem ? 'withdrawn' : 'withdrawn-not-found' }
  }

  const data = {
    link: link.id,
    site: relationId(link.site),
    sourceItemId: envelope.item.id,
    dedupeKey,
    kind: envelope.item.kind,
    title: envelope.item.title,
    body: envelope.item.body,
    sourceUrl: envelope.item.sourceUrl ?? null,
    state: 'received' as const,
    receivedAt: new Date().toISOString(),
    ...receiptFields,
  }
  if (existingItem) {
    await payload.update({
      collection: 'syndicated-items',
      id: existingItem.id,
      data,
      overrideAccess: true,
    } as never)
    await audit(payload, 'renegade.item_updated', link.peerOrigin, {
      sourceItemId: envelope.item.id,
    })
    return { accepted: true, outcome: 'updated' }
  }
  await payload.create({ collection: 'syndicated-items', data, overrideAccess: true } as never)
  await audit(payload, 'renegade.item_received', link.peerOrigin, {
    sourceItemId: envelope.item.id,
  })
  return { accepted: true, outcome: 'received' }
}

/**
 * Revoking a link is the receiver's enforcement, applied locally and
 * immediately: the link stops accepting deliveries, and every item it
 * previously delivered is withdrawn from the read path.
 */
export async function revokePeerLink(payload: PayloadLike, linkId: string) {
  const link = (await payload.findByID({
    collection: 'renegade-peer-links',
    id: linkId,
    depth: 0,
    overrideAccess: true,
  })) as unknown as PeerLinkDoc
  if (link.state !== 'revoked')
    await payload.update({
      collection: 'renegade-peer-links',
      id: link.id,
      data: { state: 'revoked', revokedAt: new Date().toISOString() },
      overrideAccess: true,
    })
  const withdrawn = await payload.update({
    collection: 'syndicated-items',
    where: {
      and: [{ link: { equals: link.id } }, { state: { equals: 'received' } }],
    },
    data: { state: 'withdrawn' },
    overrideAccess: true,
  })
  const withdrawnCount = Array.isArray(withdrawn?.docs) ? withdrawn.docs.length : 0
  await audit(payload, 'renegade.link_revoked', link.peerOrigin, { withdrawnCount })
  return { link, withdrawnCount }
}

/** The public read path for syndicated content: active receipts only. */
export async function listSyndicatedItems(payload: PayloadLike, siteId: string) {
  const result = await payload.find({
    collection: 'syndicated-items',
    where: {
      and: [{ site: { equals: siteId } }, { state: { equals: 'received' } }],
    },
    sort: '-receivedAt',
    limit: 100,
    depth: 0,
    overrideAccess: true,
  })
  return result.docs
}

export async function resolveInstallOrigin(payload: PayloadLike): Promise<string> {
  const settings = (await payload.findGlobal({
    slug: 'network-settings',
    overrideAccess: true,
  })) as { canonicalOrigin?: string }
  if (settings.canonicalOrigin) return normalizePeerOrigin(settings.canonicalOrigin)
  if (process.env.APP_URL) return normalizePeerOrigin(process.env.APP_URL)
  throw new Error('Install origin is not configured (network settings canonicalOrigin or APP_URL).')
}

export type SyndicationTransport = (url: string, init: RequestInit) => Promise<Response>

const defaultTransport: SyndicationTransport = async (url, init) =>
  safeFetch(
    url,
    { ...init, method: 'POST' },
    {
      allowPrivate:
        // RC4-12 (#70): guard parity with src/modules/core/config.ts —
        // the AP path refuses NETWORK_ALLOW_PRIVATE_DEVELOPMENT outside
        // development; the Renegade-link transport must do the same.
        (process.env.NETWORK_ALLOW_PRIVATE_DEVELOPMENT === 'true' &&
          (process.env.NODE_ENV ?? 'development') === 'development') ||
        isConfiguredLocalPeer(url),
      maxRedirects: 0,
      retries: 0,
    },
  )

export const RENEGADE_DELIVERY_MAX_ATTEMPTS = 3

type RenegadeDeliveryDoc = {
  id: string
  link: unknown
  sourceItemId: string
  kind: 'item' | 'withdraw'
  envelope: SyndicationEnvelope
  status: 'queued' | 'sending' | 'delivered' | 'failed'
  attempts: number
  receipt?: { accepted?: boolean; outcome?: string } | null
}

/**
 * RC4-12 (#70): durable outbox execution. One attempt against the peer:
 * marks the record sending, signs with the env key (key id from
 * RENEGADE_LINK_KEY_ID, default 'legacy'), performs transport, and
 * persists the peer's {accepted, outcome} receipt. Failures increment
 * attempts; the record returns to 'queued' until the attempt budget is
 * exhausted, then lands 'failed' (terminal). Non-terminal failures
 * rethrow so the job runner's backoff retry engages.
 */
export async function executeRenegadeDelivery(
  payload: PayloadLike,
  deliveryId: string,
  transport: SyndicationTransport = defaultTransport,
) {
  const record = (await payload.findByID({
    collection: 'renegade-deliveries',
    id: deliveryId,
    depth: 0,
    overrideAccess: true,
  } as never)) as unknown as RenegadeDeliveryDoc
  if (record.status === 'delivered' || record.status === 'failed') return record
  const link = (await payload.findByID({
    collection: 'renegade-peer-links',
    id: relationId(record.link),
    depth: 0,
    overrideAccess: true,
  })) as unknown as PeerLinkDoc
  const attempt = (record.attempts ?? 0) + 1
  await payload.update({
    collection: 'renegade-deliveries',
    id: record.id,
    data: { status: 'sending', attempts: attempt },
    overrideAccess: true,
  } as never)
  try {
    if (link.state !== 'active')
      throw new Error('Syndication link is not active; refusing to send.')
    const privateKeyPem = process.env.RENEGADE_LINK_PRIVATE_KEY_PEM?.replace(/\\n/g, '\n')
    if (!privateKeyPem)
      throw new Error('RENEGADE_LINK_PRIVATE_KEY_PEM is not configured; cannot sign syndication.')
    const envelope = record.envelope
    const rawBody = JSON.stringify(envelope)
    const { date, signature } = signSyndicationRequest(
      privateKeyPem,
      rawBody,
      envelope.recipientOrigin,
    )
    const response = await transport(`${link.peerOrigin}${RENEGADE_LINK_PATH}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-renegade-origin': envelope.sourceOrigin,
        'x-renegade-date': date,
        'x-renegade-signature': signature,
        'x-renegade-key-id': senderKeyId(),
      },
      body: rawBody,
    })
    if (!response.ok)
      throw new Error(
        `Peer refused syndication delivery (${response.status}): ${await response
          .text()
          .then((text) => text.slice(0, 300))
          .catch(() => '')}`,
      )
    const receipt = (await response.json().catch(() => ({ accepted: true }))) as {
      accepted: boolean
      outcome?: string
    }
    await payload.update({
      collection: 'renegade-deliveries',
      id: record.id,
      data: { status: 'delivered', receipt, lastError: null },
      overrideAccess: true,
    } as never)
    return { ...record, status: 'delivered' as const, attempts: attempt, receipt }
  } catch (error) {
    const terminal = attempt >= RENEGADE_DELIVERY_MAX_ATTEMPTS
    await payload.update({
      collection: 'renegade-deliveries',
      id: record.id,
      data: {
        status: terminal ? 'failed' : 'queued',
        lastError: String(error).slice(0, 500),
      },
      overrideAccess: true,
    } as never)
    if (!terminal) throw error
    return { ...record, status: 'failed' as const, attempts: attempt }
  }
}

/**
 * RC4-12 (#70): sendSyndication now writes a durable delivery record
 * FIRST (renegade-deliveries), with the next per link+item sequence and
 * a fresh deliveryId. With an explicit transport (tests, in-process
 * callers) it executes immediately and keeps the historical synchronous
 * return contract ({accepted, outcome} from the peer's receipt). Without
 * one it queues the renegade-delivery background task and returns the
 * queued record's identity.
 */
export async function sendSyndication(
  payload: PayloadLike,
  input: {
    linkId: string
    kind: 'item' | 'withdraw'
    item: SyndicationItem
    transport?: SyndicationTransport
  },
) {
  const link = (await payload.findByID({
    collection: 'renegade-peer-links',
    id: input.linkId,
    depth: 0,
    overrideAccess: true,
  })) as unknown as PeerLinkDoc
  if (link.state !== 'active') throw new Error('Syndication link is not active; refusing to send.')
  const sourceOrigin = await resolveInstallOrigin(payload)
  const validated = validateSyndicationItem(input.item, sourceOrigin)
  const prior = await payload.find({
    collection: 'renegade-deliveries',
    where: { link: { equals: link.id } },
    sort: '-createdAt',
    limit: 200,
    depth: 0,
    overrideAccess: true,
  } as never)
  const lastSequence = (
    prior.docs as unknown as Array<{ envelope?: SyndicationEnvelope; sourceItemId?: string }>
  )
    .filter((doc) => (doc.envelope?.item?.id ?? doc.sourceItemId) === validated.id)
    .reduce((max, doc) => Math.max(max, doc.envelope?.sequence ?? 0), 0)
  const envelope: SyndicationEnvelope = {
    protocol: RENEGADE_LINK_PROTOCOL,
    kind: input.kind,
    sourceOrigin,
    recipientOrigin: link.peerOrigin,
    deliveryId: randomUUID(),
    sequence: lastSequence + 1,
    via: [sourceOrigin],
    item: validated,
  }
  const record = (await payload.create({
    collection: 'renegade-deliveries',
    data: {
      link: link.id,
      sourceItemId: validated.id,
      kind: input.kind,
      envelope,
      status: 'queued',
      attempts: 0,
    },
    overrideAccess: true,
  } as never)) as unknown as RenegadeDeliveryDoc
  if (input.transport) {
    const executed = await executeRenegadeDelivery(payload, String(record.id), input.transport)
    if (executed.status === 'failed')
      throw new Error(
        `Peer refused syndication delivery after ${RENEGADE_DELIVERY_MAX_ATTEMPTS} attempts.`,
      )
    return {
      accepted: Boolean(executed.receipt?.accepted),
      outcome: executed.receipt?.outcome,
      deliveryId: envelope.deliveryId,
      sequence: envelope.sequence,
    }
  }
  await queueJobGuarded(payload, {
    task: 'renegade-delivery',
    input: { deliveryId: String(record.id) },
    queue: 'operations',
  } as never)
  return {
    accepted: false,
    outcome: 'queued',
    deliveryId: envelope.deliveryId,
    sequence: envelope.sequence,
    recordId: String(record.id),
  }
}
