import config from '@payload-config'
import { getPayload } from 'payload'

import { consumeInboundWebhookRateLimit } from '@/modules/integrations/rate-limit'
import {
  ingestInboundTelecomMessage,
  parseHttpsmsInbound,
  parseTwilioInboundForm,
  resolveHttpsmsApiKey,
  resolveTwilioAuthToken,
  timingSafeStringEqual,
  twilioWebhookUrl,
  verifyTwilioSignature,
  type ParsedInboundTelecom,
} from '@/modules/telecom/inbound-webhook'

/**
 * HARD-03 / RC4-07 req 5: live telecom inbound ingestion.
 *
 * Before this route, the STOP/START/HELP processor
 * (processInboundTelecomMessage) was reachable only from the
 * operator-authenticated admin simulate route, so a real subscriber
 * texting STOP to a live provider never reached it. This route is the
 * provider-facing front door: flood shedding first, then per-provider
 * authentication (Twilio's X-Twilio-Signature HMAC; httpSMS's account
 * API key presented in the x-api-key header, the same credential the
 * adapter authenticates API calls with), then the shared processor.
 * Unauthenticated or unresolvable events change no state.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ provider: string }> },
) {
  const provider = (await params).provider
  if (provider !== 'twilio' && provider !== 'httpsms')
    return Response.json({ error: 'Unknown telecom provider.' }, { status: 404 })

  // Flood shedding happens before signature verification or any
  // database work; a rate-limited callback is not processed at all.
  const limit = consumeInboundWebhookRateLimit('telecom-webhook')
  if (!limit.allowed)
    return Response.json(
      { error: 'Too many webhook requests.' },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfter) } },
    )

  const raw = await request.text()
  let message: ParsedInboundTelecom | null = null

  if (provider === 'twilio') {
    const authToken = resolveTwilioAuthToken()
    if (!authToken)
      return Response.json(
        { error: 'Telecom webhook is not configured for this provider.' },
        { status: 503 },
      )
    const parsed = parseTwilioInboundForm(raw)
    const signature = request.headers.get('x-twilio-signature') ?? ''
    if (
      !verifyTwilioSignature({
        authToken,
        url: twilioWebhookUrl(),
        params: parsed.params,
        signature,
      })
    )
      return Response.json({ error: 'Invalid provider signature.' }, { status: 401 })
    message = parsed.message
  } else {
    const apiKey = resolveHttpsmsApiKey()
    if (!apiKey)
      return Response.json(
        { error: 'Telecom webhook is not configured for this provider.' },
        { status: 503 },
      )
    const presented = request.headers.get('x-api-key') ?? ''
    if (!timingSafeStringEqual(presented, apiKey))
      return Response.json({ error: 'Invalid provider credential.' }, { status: 401 })
    const parsed = parseHttpsmsInbound(raw)
    if (parsed.ignoredEvent) return Response.json({ accepted: true, ignored: true })
    message = parsed.message
  }

  if (!message || !message.from || message.text === undefined)
    return Response.json({ error: 'Invalid provider event.' }, { status: 400 })

  const result = await ingestInboundTelecomMessage(await getPayload({ config }), {
    provider,
    message,
    host: request.headers.get('host'),
  })
  if (!result.sites.length)
    return Response.json(
      { error: 'Unable to resolve a site for this inbound message.' },
      { status: 400 },
    )
  return Response.json({
    accepted: true,
    action: result.results[0]?.action,
    sites: result.sites.length,
    deliveriesCancelled: result.deliveriesCancelled,
  })
}
