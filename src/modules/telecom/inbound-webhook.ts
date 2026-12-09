/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Payload } from 'payload'

import { publicSiteForHost } from '../public/site-scope'
import { decryptSecret } from '../social/security'
import { normalizeE164Phone, telecomDigest } from './contracts'
import { processInboundTelecomMessage, type InboundTelecomProcessResult } from './service'

type Doc = Record<string, any>

export type TelecomWebhookProvider = 'twilio' | 'httpsms'

/**
 * HARD-03 / RC4-07 req 5 (live ingestion) + req 1 (credential handling).
 *
 * Until this module existed, `processInboundTelecomMessage` — the fully
 * built STOP/START/HELP processor — was reachable only from the
 * operator-authenticated admin simulate route. The provider webhook
 * route (api/telecom/webhook/[provider]) authenticates real carrier
 * callbacks here and feeds them to that same processor. No second
 * ingestion path was built; this file is authentication, parsing and
 * site resolution only.
 *
 * Credential resolution mirrors the send path's rule (see
 * selectTelecomAdapter): an `*_ENC` envelope variable, when present,
 * wins over the plaintext variable, and a decryption failure fails
 * closed — it never falls back to plaintext.
 */
function resolveProviderSecret(
  env: NodeJS.ProcessEnv,
  encName: string,
  plainName: string,
): string | null {
  const enc = env[encName]
  if (enc && enc.trim()) {
    try {
      const decrypted = decryptSecret(enc.trim().replace(/^enc:/, ''))
      return decrypted ? decrypted : null
    } catch {
      return null
    }
  }
  const plain = env[plainName]
  return plain && plain.trim() ? plain.trim() : null
}

export function resolveTwilioAuthToken(env: NodeJS.ProcessEnv = process.env): string | null {
  return resolveProviderSecret(env, 'TWILIO_AUTH_TOKEN_ENC', 'TWILIO_AUTH_TOKEN')
}

export function resolveHttpsmsApiKey(env: NodeJS.ProcessEnv = process.env): string | null {
  return resolveProviderSecret(env, 'HTTPSMS_API_KEY_ENC', 'HTTPSMS_API_KEY')
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8')
  const right = Buffer.from(b, 'utf8')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

/**
 * The public URL Twilio signs for this route. Twilio's signature covers
 * the exact webhook URL configured in the carrier console, which is the
 * route's public URL under the installation's APP_URL origin.
 */
export function twilioWebhookUrl(env: NodeJS.ProcessEnv = process.env): string {
  const origin = (env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '')
  return `${origin}/api/telecom/webhook/twilio`
}

/**
 * Twilio's request-validation scheme: base64(HMAC-SHA1(authToken,
 * url + concat of alphabetically sorted POST parameter name+value
 * pairs)). Compared in constant time.
 */
export function verifyTwilioSignature(input: {
  authToken: string
  url: string
  params: Record<string, string>
  signature: string
}): boolean {
  const data = Object.keys(input.params)
    .sort()
    .reduce((acc, key) => acc + key + input.params[key], input.url)
  const expected = createHmac('sha1', input.authToken)
    .update(Buffer.from(data, 'utf8'))
    .digest('base64')
  return timingSafeStringEqual(expected, input.signature)
}

export type ParsedInboundTelecom = {
  from: string
  to: string
  text: string
  providerMessageId?: string
}

export function parseTwilioInboundForm(rawBody: string): {
  params: Record<string, string>
  message: ParsedInboundTelecom | null
} {
  const search = new URLSearchParams(rawBody)
  const params: Record<string, string> = {}
  for (const [key, value] of search.entries()) params[key] = value
  const from = params.From
  const to = params.To
  const text = params.Body
  if (!from || !to || text === undefined) return { params, message: null }
  return {
    params,
    message: { from, to, text, providerMessageId: params.MessageSid || undefined },
  }
}

export function parseHttpsmsInbound(rawBody: string): {
  message: ParsedInboundTelecom | null
  /** True when the payload is a well-formed httpSMS event that is not an inbound-message event. */
  ignoredEvent: boolean
} {
  let body: Doc
  try {
    body = JSON.parse(rawBody) as Doc
  } catch {
    return { message: null, ignoredEvent: false }
  }
  const eventType = typeof body.type === 'string' ? body.type : undefined
  if (eventType && eventType !== 'message.phone.received') {
    return { message: null, ignoredEvent: true }
  }
  const data = (body.data ?? body) as Doc
  const from = data.from ?? data.contact
  const to = data.to ?? data.owner ?? undefined
  const text = data.content ?? data.message ?? data.text
  if (!from || typeof text !== 'string') return { message: null, ignoredEvent: false }
  return {
    message: {
      from: String(from),
      to: to ? String(to) : '',
      text,
      providerMessageId: data.id ? String(data.id) : undefined,
    },
    ignoredEvent: false,
  }
}

function relationId(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'object') {
    const id = (value as Doc).id ?? value
    return id === null || id === undefined ? undefined : String(id)
  }
  return String(value)
}

/**
 * An inbound text carries no site identity of its own. Resolution order:
 * (1) the sites this phone number already has telecom deliveries with —
 * the realistic case, since STOP/START replies come from messaged
 * numbers, and every such site must honor the keyword; (2) the site the
 * request host belongs to; (3) a single-site installation's only site.
 * No match resolves to an empty list and the route refuses the event
 * rather than guessing a tenant.
 */
export async function resolveInboundTelecomSites(
  payload: Payload,
  input: { phoneHash: string; host: string | null },
): Promise<string[]> {
  const deliveries = await payload.find({
    collection: 'telecom-deliveries',
    where: { recipientPhoneHash: { equals: input.phoneHash } },
    limit: 100,
    depth: 0,
    overrideAccess: true,
  } as never)
  const sites: string[] = []
  for (const doc of (deliveries as { docs: Doc[] }).docs) {
    const siteId = relationId(doc.site)
    if (siteId && !sites.includes(siteId)) sites.push(siteId)
  }
  if (sites.length) return sites

  try {
    const hostSite = await publicSiteForHost(payload, input.host)
    if (hostSite) return [hostSite]
  } catch {
    // Host resolution is a fallback; its failure must not mask the
    // single-site fallback below.
  }

  const allSites = await payload.find({
    collection: 'sites',
    where: { lifecycle: { equals: 'active' } },
    limit: 2,
    depth: 0,
    overrideAccess: true,
  } as never)
  const docs = (allSites as { docs: Doc[] }).docs
  if (docs.length === 1) return [String(docs[0].id)]
  return []
}

export type InboundTelecomIngestResult = {
  sites: string[]
  results: InboundTelecomProcessResult[]
  deliveriesCancelled: number
}

export async function ingestInboundTelecomMessage(
  payload: Payload,
  input: {
    provider: TelecomWebhookProvider
    message: ParsedInboundTelecom
    host: string | null
  },
): Promise<InboundTelecomIngestResult> {
  const normalizedFrom = normalizeE164Phone(input.message.from)
  const phoneHash = telecomDigest(normalizedFrom.e164)
  const sites = await resolveInboundTelecomSites(payload, {
    phoneHash,
    host: input.host,
  })
  const results: InboundTelecomProcessResult[] = []
  let deliveriesCancelled = 0
  for (const siteId of sites) {
    const result = await processInboundTelecomMessage(payload, {
      siteId,
      fromE164: input.message.from,
      toE164: input.message.to,
      text: input.message.text,
      providerMessageId: input.message.providerMessageId,
      provider: input.provider,
    })
    results.push(result)
    deliveriesCancelled += result.deliveriesCancelled ?? 0
  }
  return { sites, results, deliveriesCancelled }
}
