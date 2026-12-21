import { socialFetch } from './dispatch-boundary'
import {
  classifySendHttpError,
  retryAfterSecondsOf,
  type EngagementContext,
  type EngagementSendOutcome,
  type SocialEngagementAdapter,
} from './engagement'
import {
  registerInboundNormalizer,
  registerInboundProjectionHook,
  type InboundNormalizer,
  type NormalizedInboundItem,
} from './inbound'
import { applyWhatsAppInboundHook } from './whatsapp'
import { whatsappWindowExpiresAt } from './whatsapp-rules'

/**
 * WhatsApp slice — WhatsApp Business Cloud API adapter
 * (extended channel; pre-clear adopted 2026-12-19; CAPABILITY-
 * MATRIX: read / reply / DM documented, REVIEW-GATED on the
 * owner's own WABA + business verification — charter R17).
 *
 * Posture, per the adopted pre-clear:
 *   - the install owner connects their OWN WhatsApp Business
 *     Account, phone number and token (BYO, like X credits);
 *     `externalAccountId` is the provider phone-number id and
 *     the credential envelope carries `accessToken` + `wabaId`;
 *   - inbound is webhook-only: the Cloud API offers no message
 *     history read, so there is deliberately no poll source —
 *     polling a surface that does not exist would be faking it;
 *   - free-form replies ride `replyPrivate` inside the 24-hour
 *     window the projection stamps on the conversation; outside
 *     it the only send is an approved template
 *     (`templateMessage`), gated by the executor's opt-in +
 *     spend preflight in whatsapp.ts;
 *   - app + API coexistence is honest-unsupported (it requires
 *     a Meta Solution Partner / Tech Provider): assisted
 *     fallback — open the conversation in WhatsApp — covers
 *     the gap, and nothing here pretends otherwise;
 *   - reconciliation stays `unknown`: the Cloud API cannot
 *     re-read a sent message, so an unproven send quarantines
 *     for reviewed disposition (the Telegram precedent).
 *     Delivery-status webhooks exist but are not projected as
 *     items and never promote an unknown intent on their own.
 */

const graphBase = (context: EngagementContext): string => {
  const credentials = context.credentials ?? {}
  return (
    credentials.graphBase ||
    credentials.service ||
    'https://graph.facebook.com/v20.0'
  ).replace(/\/+$/, '')
}

const accessToken = (context: EngagementContext): string => {
  const credentials = context.credentials ?? {}
  const token = credentials.accessToken || ''
  if (!token)
    throw new Error('Reconnect the WhatsApp account with a Cloud API access token for engagement.')
  return token
}

const record = (value: unknown): Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {}

async function sendWhatsAppMessage(
  context: EngagementContext,
  payloadBody: Record<string, unknown>,
): Promise<EngagementSendOutcome> {
  const phoneNumberId = context.externalAccountId
  if (!phoneNumberId)
    return {
      kind: 'failed',
      message: 'WhatsApp engagement requires the phone number id (externalAccountId).',
    }
  let dispatched = false
  try {
    dispatched = true
    const response = await socialFetch(`${graphBase(context)}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken(context)}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ messaging_product: 'whatsapp', ...payloadBody }),
    })
    const data: any = await response.json().catch(() => null)
    if (!response.ok) {
      const providerCode = data?.error?.code ? String(data.error.code) : undefined
      const providerMessage = String(
        data?.error?.message ?? `WhatsApp Cloud API returned HTTP ${response.status}`,
      )
      // 131047 is Meta's re-engagement refusal: the 24-hour
      // window is closed and the only lawful send is a
      // template. Name it plainly so the operator is not left
      // guessing why a queued reply failed.
      const message =
        providerCode === '131047'
          ? 'WhatsApp refused the free-form message: the 24-hour service window is closed (error 131047). Only an approved template can be sent outside the window.'
          : providerMessage
      const classified = classifySendHttpError({
        network: 'WhatsApp',
        status: response.status,
        message,
        dispatched,
        retryAfterSeconds: retryAfterSecondsOf(response),
        providerCode,
      })
      return classified.kind === 'failed'
        ? {
            kind: 'failed',
            message: classified.message,
            retryAfterSeconds: classified.retryAfterSeconds,
            providerCode: classified.providerCode,
          }
        : { kind: 'unknown', message: classified.message }
    }
    const messageId = data?.messages?.[0]?.id
    if (typeof messageId !== 'string' || !messageId)
      return {
        kind: 'unknown',
        message:
          'WhatsApp response carried no message id (wamid); the outcome is unproven and stays quarantined.',
      }
    return { kind: 'confirmed', remoteId: messageId }
  } catch (error) {
    const classified = classifySendHttpError({
      network: 'WhatsApp',
      message: error instanceof Error ? error.message : String(error),
      dispatched,
    })
    return classified.kind === 'failed'
      ? { kind: 'failed', message: classified.message }
      : { kind: 'unknown', message: classified.message }
  }
}

const recipientOf = (target: { authorProviderId?: string; threadRemoteId: string }): string =>
  target.authorProviderId ?? target.threadRemoteId

export const whatsappEngagementAdapter: SocialEngagementAdapter = {
  network: 'whatsapp',

  async replyPublic() {
    return {
      kind: 'unsupported',
      reason:
        'WhatsApp has no public engagement surface; every conversation is a private (direct) one. Use reply-private inside the service window or an approved template outside it.',
    }
  },

  async moderate() {
    return {
      kind: 'unsupported',
      reason:
        'WhatsApp documents no hide or delete of a customer’s messages for the business; moderation actions stay disabled.',
    }
  },

  async reconcileReply() {
    return {
      kind: 'unknown',
      message:
        'WhatsApp offers no message re-read, so an unproven send cannot be reconciled from provider truth; it stays quarantined for reviewed manual disposition.',
    }
  },

  async replyPrivate(context, target, text) {
    const to = recipientOf(target)
    if (!to) return { kind: 'failed', message: 'WhatsApp private reply has no recipient identity.' }
    return sendWhatsAppMessage(context, {
      recipient_type: 'individual',
      to,
      type: 'text',
      text: { body: text },
    })
  },

  async reconcilePrivateReply() {
    return {
      kind: 'unknown',
      message:
        'WhatsApp offers no message re-read, so an unproven private reply cannot be reconciled from provider truth; it stays quarantined for reviewed manual disposition.',
    }
  },

  async templateMessage(context, target, template) {
    const to = recipientOf(target)
    if (!to) return { kind: 'failed', message: 'WhatsApp template send has no recipient identity.' }
    return sendWhatsAppMessage(context, {
      recipient_type: 'individual',
      to,
      type: 'template',
      template: {
        name: template.name,
        language: { code: template.language },
        ...(template.parameters.length
          ? {
              components: [
                {
                  type: 'body',
                  parameters: template.parameters.map((text) => ({ type: 'text', text })),
                },
              ],
            }
          : {}),
      },
    })
  },
}

/* ----------------------------- normalizer ----------------------------- */

/**
 * Consumes one verified webhook change (the unit payload the
 * WhatsApp verifier splits out: `{ field: 'messages', value }`).
 * Customer messages project as direct/private items keyed on
 * the sender's wa_id, each carrying the 24-hour window expiry
 * it opens. Delivery-status entries (`value.statuses`) are
 * receipts for outbound sends, not conversation items, and are
 * deliberately not projected.
 */
export const whatsappWebhookNormalizer: InboundNormalizer = (unitPayload) => {
  const change = record(unitPayload)
  const value = record(change.value)
  const contacts = new Map<string, string>()
  for (const contact of Array.isArray(value.contacts) ? value.contacts : []) {
    const wrapped = record(contact)
    const waId = typeof wrapped.wa_id === 'string' ? wrapped.wa_id : ''
    const profile = record(wrapped.profile)
    if (waId && typeof profile.name === 'string') contacts.set(waId, profile.name)
  }
  const items: NormalizedInboundItem[] = []
  for (const raw of Array.isArray(value.messages) ? value.messages : []) {
    const message = record(raw)
    const messageId = typeof message.id === 'string' ? message.id : ''
    const from = typeof message.from === 'string' ? message.from : ''
    if (!messageId || !from) continue
    const timestampSeconds = Number(message.timestamp)
    const remoteAt = Number.isFinite(timestampSeconds)
      ? new Date(timestampSeconds * 1000).toISOString()
      : new Date().toISOString()
    const type = typeof message.type === 'string' ? message.type : 'text'
    let body = ''
    const attachments: unknown[] = []
    if (type === 'text') {
      body = typeof record(message.text).body === 'string' ? record(message.text).body : ''
    } else if (type === 'reaction') {
      const reaction = record(message.reaction)
      body = typeof reaction.emoji === 'string' ? reaction.emoji : ''
      attachments.push({
        kind: 'reaction',
        messageId: typeof reaction.message_id === 'string' ? reaction.message_id : null,
      })
    } else {
      const media = record(message[type])
      if (typeof media.caption === 'string') body = media.caption
      attachments.push({ kind: type, mediaId: typeof media.id === 'string' ? media.id : null })
    }
    items.push({
      remoteObjectId: messageId,
      eventKind: 'create',
      channelType: 'direct',
      threadRemoteId: from,
      rootRemoteId: from,
      participant: {
        providerActorId: from,
        displayName: contacts.get(from),
      },
      body,
      visibility: 'private',
      remoteAt,
      version: Number.isFinite(timestampSeconds) ? timestampSeconds * 1000 : undefined,
      policyExpiresAt: whatsappWindowExpiresAt(remoteAt),
      attachments,
    })
  }
  return items
}

export const registerWhatsAppEngagement = (): void => {
  registerInboundNormalizer('whatsapp', whatsappWebhookNormalizer)
  registerInboundProjectionHook('whatsapp', async (payload, input) => {
    await applyWhatsAppInboundHook(payload, input)
  })
}
