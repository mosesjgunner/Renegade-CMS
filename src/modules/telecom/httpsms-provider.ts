import { configuredSecretValues, redact } from '../core/logging'
import {
  calculateSmsSegments,
  type RecipientTelecomCapability,
  type TelecomProviderCapabilities,
} from './contracts'
import {
  normalizeTelecomError,
  type MessagingProviderAdapter,
  type TelecomDeliveryHealth,
  type TelecomDeliveryRequest,
  type TelecomDeliveryResult,
  type TelecomSenderIdentity,
  type TelecomSenderReadiness,
} from './delivery'

/**
 * httpSMS telecom adapter (RC4-07, area #31).
 *
 * httpSMS (httpsms.com, open source) turns an Android phone with a SIM
 * into an SMS gateway behind an HTTPS API: POST /v1/messages/send
 * queues the message, the phone sends it through the Android SMS API,
 * and the message entity reports pending -> sent -> delivered /
 * failed / expired truthfully. This adapter is the sovereign-leaning
 * option for the telecom seam: a self-hoster sends through their own
 * phone and SIM instead of renting CPaaS per message.
 *
 * HONEST LIMITS — read before enabling (disclosed to and accepted by
 * Matthew, Nov 30, 2026): httpSMS is NOT fully sovereign. Even with a
 * self-hosted httpSMS server, the API wakes the Android phone through
 * Firebase Cloud Messaging — a Google-operated push service that
 * cannot be self-hosted — and the upstream phone app also relies on
 * Firebase Auth / SMTP and a Cloudflare Turnstile check. Sending
 * rides a consumer SIM: carrier bulk-messaging policies apply,
 * throughput is one phone's pace, and the phone is a single point of
 * failure. Position this adapter as the small-install / self-hosted
 * option, never the mass-marketing rail, and never market it as
 * fully sovereign.
 */
export type HttpsmsTelecomConfig = {
  apiKey?: string
  fromNumber?: string
  apiBaseUrl?: string
  timeoutMs?: number
  allowOutboundLiveSend?: boolean
}

export const httpsmsProviderCapabilities: TelecomProviderCapabilities = {
  version: 1,
  channels: ['sms'],
  rcs: {
    basic: false,
    richCards: false,
    carousels: false,
    capabilityLookup: false,
    verifiedSender: false,
  },
  senderTypes: ['longcode'],
  supportedDestinations: ['*'],
  rateLimits: {
    // One physical phone sends serially; httpSMS itself queues and
    // paces dispatch per phone. Declare a conservative ceiling rather
    // than a CPaaS-class rate the hardware cannot meet.
    messagesPerSecond: 1,
  },
  // httpSMS itself forwards received messages via webhooks
  // (message.phone.received), and processInboundTelecomMessage handles
  // STOP/START/HELP. HARD-03 built the missing route
  // (api/telecom/webhook/httpsms, authenticated by the account API key
  // in the x-api-key header), so inbound keywords now reach the
  // processor. Live carrier proof remains owner-side (their httpSMS
  // account and webhook configuration).
  supportsInboundKeywords: true,
  // The message entity carries sent/delivered/failed/expired states
  // and httpSMS emits matching webhook events.
  supportsDeliveryReceipts: true,
  supportsReconciliation: true,
}

type HttpsmsMessage = {
  id?: string
  status?: string
  failure_reason?: string | null
}

type HttpsmsApiResponse = {
  data?: HttpsmsMessage | HttpsmsMessage[]
  message?: string
  status?: string
}

export function createHttpsmsTelecomAdapter(
  config: HttpsmsTelecomConfig,
): MessagingProviderAdapter {
  const apiKey = config.apiKey?.trim()
  const baseUrl = (config.apiBaseUrl || 'https://api.httpsms.com').replace(/\/+$/, '')
  const isConfigured = Boolean(apiKey)

  // The key name must match the logging module's sensitive-key
  // pattern (authorization|cookie|password|secret|token) or the value
  // is silently left out of the redaction set.
  const secrets = configuredSecretValues({ token: apiKey })

  const fetchWithTimeout = async (path: string, init: RequestInit): Promise<Response> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), config.timeoutMs ?? 10000)
    try {
      return await fetch(`${baseUrl}${path}`, {
        ...init,
        headers: {
          'x-api-key': apiKey ?? '',
          Accept: 'application/json',
          ...(init.headers ?? {}),
        },
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timer)
    }
  }

  const fetchMessage = async (messageId: string): Promise<HttpsmsMessage | null> => {
    const res = await fetchWithTimeout(`/v1/messages/${encodeURIComponent(messageId)}`, {
      method: 'GET',
    })
    if (res.status === 404) return null
    if (!res.ok) {
      throw new Error(`httpSMS message fetch failed: HTTP ${res.status}`)
    }
    const body = (await res.json().catch(() => null)) as HttpsmsApiResponse | null
    const data = body?.data
    return data && !Array.isArray(data) ? data : null
  }

  return {
    id: 'httpsms-telecom',
    channelCapabilities: ['sms'],
    contract: httpsmsProviderCapabilities,

    async lookupRecipientCapability(recipientPhone: string): Promise<RecipientTelecomCapability> {
      // No carrier capability lookup exists on this rail; do not
      // advertise RCS readiness the phone cannot prove.
      return {
        phone: recipientPhone,
        rcsSupported: false,
        checkedAt: new Date().toISOString(),
      }
    },

    async verifyConnection(): Promise<TelecomDeliveryHealth> {
      if (!isConfigured) {
        return {
          provider: 'httpsms-telecom',
          status: 'disabled',
          error: {
            kind: 'permanent',
            code: 'authentication_failed',
            message: 'httpSMS API key is not configured.',
          },
        }
      }

      try {
        // Heartbeats are the phone's pulse in httpSMS: an authenticated
        // read proves the API and key work, and the rows prove whether
        // any phone is actually alive behind them.
        const res = await fetchWithTimeout('/v1/heartbeats?limit=1', { method: 'GET' })
        if (!res.ok) {
          const text = await res.text().catch(() => '')
          return {
            provider: 'httpsms-telecom',
            status: 'degraded',
            error: {
              kind: 'permanent',
              code: 'authentication_failed',
              message: String(
                redact(`httpSMS connection verification failed: ${res.status} ${text}`, secrets),
              ),
            },
          }
        }
        const body = (await res.json().catch(() => null)) as HttpsmsApiResponse | null
        const heartbeats = Array.isArray(body?.data) ? body.data : []
        if (heartbeats.length === 0) {
          return {
            provider: 'httpsms-telecom',
            status: 'degraded',
            error: {
              kind: 'retryable',
              code: 'temporary_carrier_error',
              message:
                'httpSMS API accepted the key but no phone heartbeat is recorded — the Android phone may be offline or not yet paired.',
            },
          }
        }
        return { provider: 'httpsms-telecom', status: 'healthy' }
      } catch (err) {
        return {
          provider: 'httpsms-telecom',
          status: 'degraded',
          error: normalizeTelecomError(err),
        }
      }
    },

    async health(): Promise<TelecomDeliveryHealth> {
      if (!isConfigured) {
        return { provider: 'httpsms-telecom', status: 'disabled' }
      }
      return this.verifyConnection()
    },

    async senderReadiness(sender?: TelecomSenderIdentity): Promise<TelecomSenderReadiness> {
      if (!isConfigured) {
        return {
          provider: 'httpsms-telecom',
          status: 'unconfigured',
          reason: 'httpSMS API key is not configured.',
        }
      }

      const activeFrom = sender?.from || config.fromNumber
      if (!activeFrom) {
        return {
          provider: 'httpsms-telecom',
          status: 'unconfigured',
          reason: 'No httpSMS phone number configured (HTTPSMS_FROM_NUMBER).',
        }
      }

      return {
        provider: 'httpsms-telecom',
        status: 'degraded',
        reason:
          'The sending phone and its consumer SIM are the operator’s own; carrier registration and bulk-sending approval are not verified by this adapter.',
        sender: sender ?? { from: activeFrom, type: 'longcode' },
        registrationStatus: 'pending',
      }
    },

    async send(request: TelecomDeliveryRequest): Promise<TelecomDeliveryResult> {
      if (!isConfigured) {
        return {
          ok: false,
          provider: 'httpsms-telecom',
          failure: {
            kind: 'permanent',
            code: 'authentication_failed',
            message: 'httpSMS API key is not configured.',
          },
        }
      }

      if (!config.allowOutboundLiveSend) {
        return {
          ok: false,
          provider: 'httpsms-telecom',
          failure: {
            kind: 'permanent',
            code: 'telecom_disabled',
            message:
              'Outbound live SMS/RCS transmission requires explicit TELECOM_ALLOW_OUTBOUND=true configuration.',
          },
        }
      }

      if (request.channel !== 'sms') {
        return {
          ok: false,
          provider: 'httpsms-telecom',
          failure: {
            kind: 'permanent',
            code: 'capability_mismatch',
            message: 'This adapter implements SMS only. RCS/MMS dispatch is unavailable.',
          },
        }
      }

      if (request.mediaUrls && request.mediaUrls.length > 0) {
        return {
          ok: false,
          provider: 'httpsms-telecom',
          failure: {
            kind: 'permanent',
            code: 'capability_mismatch',
            message:
              'This adapter implements text SMS only; media attachments (MMS) are not sent by it.',
          },
        }
      }

      const segmentCalc = calculateSmsSegments(request.text)

      let res: Response
      try {
        res = await fetchWithTimeout('/v1/messages/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            content: request.text,
            from: config.fromNumber || request.from,
            to: request.to,
            // httpSMS echoes this client-side tracker on the message,
            // which is what makes later reconciliation by ID honest.
            request_id: request.idempotencyKey,
          }),
        })
      } catch (err) {
        // No HTTP response at all: the API may or may not have queued
        // the message. Never report a blindly retryable known failure.
        const failure = normalizeTelecomError(err)
        return {
          ok: false,
          provider: 'httpsms-telecom',
          failure: {
            kind: 'unknown',
            code: failure.code === 'timeout' ? 'timeout' : 'unknown_outcome',
            message: String(
              redact(
                `httpSMS send could not be confirmed (${failure.message}). Reconciliation is required before any retry.`,
                secrets,
              ),
            ),
          },
        }
      }

      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as HttpsmsApiResponse | null
        const providerMessage = body?.message || `httpSMS returned HTTP ${res.status}`
        if (res.status === 401 || res.status === 403) {
          return {
            ok: false,
            provider: 'httpsms-telecom',
            failure: {
              kind: 'permanent',
              code: 'authentication_failed',
              message: String(redact(providerMessage, secrets)),
            },
          }
        }
        if (res.status === 429) {
          return {
            ok: false,
            provider: 'httpsms-telecom',
            failure: {
              kind: 'retryable',
              code: 'rate_limited',
              message: String(redact(providerMessage, secrets)),
              retryAfterSeconds: 30,
            },
          }
        }
        if (res.status >= 500) {
          // A server-side failure while accepting the send leaves
          // queueing unproven — settle as unknown, not known-failed.
          return {
            ok: false,
            provider: 'httpsms-telecom',
            failure: {
              kind: 'unknown',
              code: 'unknown_outcome',
              message: String(
                redact(
                  `httpSMS acceptance failed server-side (${providerMessage}). Reconciliation is required.`,
                  secrets,
                ),
              ),
            },
          }
        }
        return {
          ok: false,
          provider: 'httpsms-telecom',
          failure: {
            kind: 'permanent',
            code: 'provider_error',
            message: String(redact(providerMessage, secrets)),
          },
        }
      }

      const body = (await res.json().catch(() => null)) as HttpsmsApiResponse | null
      const message = body?.data && !Array.isArray(body.data) ? body.data : undefined
      if (!message?.id) {
        return {
          ok: false,
          provider: 'httpsms-telecom',
          failure: {
            kind: 'unknown',
            code: 'unknown_outcome',
            message:
              'Provider acceptance did not include a usable message identifier. Reconciliation is required.',
          },
        }
      }

      return {
        ok: true,
        provider: 'httpsms-telecom',
        providerMessageId: message.id,
        channel: request.channel,
        deliveryPath: 'sms-direct',
        segments: segmentCalc.segmentCount,
        // No estimatedCost: delivery rides the operator's own phone
        // plan, so the CPaaS per-segment estimate the other adapters
        // return would be a fabricated price here.
      }
    },

    async reconcile(input: {
      idempotencyKey: string
      providerMessageId?: string
    }): Promise<TelecomDeliveryResult | null> {
      if (!isConfigured || !input.providerMessageId) return null

      let message: HttpsmsMessage | null
      try {
        message = await fetchMessage(input.providerMessageId)
      } catch {
        return null
      }
      if (!message) return null

      if (message.status === 'sent' || message.status === 'delivered') {
        return {
          ok: true,
          provider: 'httpsms-telecom',
          providerMessageId: input.providerMessageId,
          channel: 'sms',
          deliveryPath: 'sms-direct',
        }
      }
      if (message.status === 'failed' || message.status === 'expired') {
        return {
          ok: false,
          provider: 'httpsms-telecom',
          failure: {
            kind: 'permanent',
            code: 'provider_error',
            message:
              message.status === 'expired'
                ? 'httpSMS reported the message expired before the phone could send it.'
                : `httpSMS reported the message failed on the phone${message.failure_reason ? ` (${message.failure_reason})` : ''}.`,
          },
        }
      }
      // pending (or any not-yet-terminal state): not settled.
      return null
    },
  }
}
