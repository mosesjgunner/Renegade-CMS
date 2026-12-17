import configPromise from '@payload-config'
import { getPayload } from 'payload'

import { credentialsForSocialAccount } from '@/modules/social/provider-runtime'
import {
  headersToMap,
  ingestWebhookDelivery,
  InboundBodyTooLargeError,
  readBoundedBody,
} from '@/modules/social/inbound'
import { webhookVerifierFor } from '@/modules/social/inbound-verifiers'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * SOI-02 — provider webhook receiver (CONTRACTS route/job matrix).
 *
 * One route family per provider. The discipline is the charter's:
 * bounded raw bytes, signature verification before parsing, durable
 * envelope persistence before ACK. A forged, oversized or malformed
 * delivery is rejected with nothing written; a valid duplicate is
 * acknowledged without a second write; an ambiguous binding is
 * persisted as quarantined and acknowledged so the provider does not
 * retry-storm an event an operator must review.
 *
 * Q3 (owner, 2026-12-17) HYBRID: this receiver serves installs whose
 * own provider app is registered (Meta) or whose bot secret the
 * install set itself (Telegram). Polling is the baseline for
 * everything else; no shared Renegade relay exists here.
 */

export async function GET(request: Request, context: { params: Promise<{ network: string }> }) {
  const { network } = await context.params
  const verifier = webhookVerifierFor(network)
  if (!verifier?.challenge)
    return Response.json({ error: 'No challenge handshake for this network.' }, { status: 404 })
  const payload = await getPayload({ config: configPromise })
  const { searchParams } = new URL(request.url)
  const accounts = await payload.find({
    collection: 'social-accounts',
    where: { network: { equals: network } },
    limit: 50,
    depth: 0,
    overrideAccess: true,
  })
  for (const account of accounts.docs as unknown as Record<string, unknown>[]) {
    const credentials = credentialsForSocialAccount(
      typeof account.connectionReference === 'string' ? account.connectionReference : null,
    )
    const secret = credentials?.[verifier.secretField]
    if (typeof secret !== 'string' || !secret) continue
    const challenge = verifier.challenge({
      query: searchParams,
      secret,
      verifyToken:
        typeof credentials?.webhookVerifyToken === 'string'
          ? credentials.webhookVerifyToken
          : undefined,
    })
    if (challenge)
      return new Response(challenge.body, {
        status: challenge.status,
        headers: { 'content-type': challenge.contentType },
      })
  }
  return Response.json({ error: 'Challenge validation failed.' }, { status: 403 })
}

export async function POST(request: Request, context: { params: Promise<{ network: string }> }) {
  const { network } = await context.params
  if (!webhookVerifierFor(network))
    return Response.json(
      { error: `No webhook verifier is registered for ${network}.` },
      { status: 404 },
    )
  let rawBody: Buffer
  try {
    rawBody = await readBoundedBody(request)
  } catch (error) {
    if (error instanceof InboundBodyTooLargeError)
      return Response.json({ error: 'Delivery exceeds the size bound.' }, { status: 413 })
    throw error
  }
  const payload = await getPayload({ config: configPromise })
  const result = await ingestWebhookDelivery(payload, {
    network,
    rawBody,
    headers: headersToMap(request.headers),
  })
  if (result.status === 'rejected')
    return Response.json({ error: result.reason ?? 'Rejected.' }, { status: 401 })
  // ACK only here — after durable persistence (or a dedupe hit, or a
  // quarantined write an operator must review).
  return Response.json(
    { received: true, status: result.status, duplicates: result.duplicates },
    { status: 200 },
  )
}
