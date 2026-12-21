/**
 * WhatsApp slice — pure rules (no Payload, no network): the
 * 24-hour service window, phone-number masking, opt-in keyword
 * detection, template rendering, and per-message billable
 * classification. Everything here is deterministic and unit
 * tested without a database; the payload-touching service lives
 * in whatsapp.ts and the provider surface in
 * engagement-whatsapp.ts.
 *
 * The rules implement the pre-clear Matthew adopted 2026-12-19:
 * reply-first inside the window, approved templates outside it,
 * no recorded opt-in = no template initiation, stop/block
 * honored immediately, and an owner-set hard cap + spend ledger
 * before the first paid send.
 */

/** Meta's customer-service window: 24 hours from the customer's last message. */
export const WHATSAPP_WINDOW_MS = 24 * 60 * 60 * 1000

/** Free service replies per business number per month (Meta, since 2026-10-01). */
export const WHATSAPP_FREE_SERVICE_REPLIES_PER_MONTH = 1000

/**
 * Default per-message estimates in USD (North America utility
 * rate, checked 2026-12-19). Estimates, not invoices: the ledger
 * records them as estimates with their pricing date, and the
 * owner can override either rate on the account's
 * transportBudget (`whatsappTemplateRateUsd` /
 * `whatsappServiceRateUsd`).
 */
export const WHATSAPP_DEFAULT_TEMPLATE_RATE_USD = 0.0034
export const WHATSAPP_DEFAULT_SERVICE_RATE_USD = 0.0034
export const WHATSAPP_PRICING_AS_OF = '2026-12-19'

/** Window expiry for a conversation whose last inbound message landed at `lastInboundIso`. */
export function whatsappWindowExpiresAt(lastInboundIso: string): string {
  return new Date(Date.parse(lastInboundIso) + WHATSAPP_WINDOW_MS).toISOString()
}

export type WhatsAppWindowState = {
  /** True while a free-form reply may be sent. */
  open: boolean
  expiresAt: string | null
  /** Milliseconds left in the window; 0 when closed or unknown. */
  msRemaining: number
}

/**
 * Window state from the conversation's stored policy expiry
 * (the projection sets it to last-inbound + 24h on every
 * WhatsApp inbound item). A conversation with no recorded
 * expiry has no proven window — it reads closed, never open.
 */
export function whatsappWindowState(
  policyExpiresAt: string | null | undefined,
  now: Date,
): WhatsAppWindowState {
  if (!policyExpiresAt) return { open: false, expiresAt: null, msRemaining: 0 }
  const expiryMs = Date.parse(policyExpiresAt)
  if (!Number.isFinite(expiryMs)) return { open: false, expiresAt: null, msRemaining: 0 }
  const msRemaining = Math.max(0, expiryMs - now.getTime())
  return { open: msRemaining > 0, expiresAt: policyExpiresAt, msRemaining }
}

/**
 * Mask a WhatsApp user id for list surfaces and logs: only the
 * last four digits survive. Phone numbers are PII (pre-clear
 * #7); the full number lives only on the participant and
 * opt-in records behind operator access.
 */
export function maskPhoneNumber(value: string): string {
  const digits = String(value ?? '').replace(/\D/g, '')
  if (digits.length <= 4) return '••••'
  return `${'•'.repeat(Math.min(digits.length - 4, 12))}${digits.slice(-4)}`
}

const STOP_KEYWORDS = new Set(['stop', 'unsubscribe', 'cancel', 'end', 'quit', 'stopall'])
const START_KEYWORDS = new Set(['start', 'unstop', 'subscribe', 'yes'])

/**
 * Opt-in keyword detection on an inbound text body. Meta honors
 * STOP-class keywords immediately; the projection applies the
 * same rule locally so a stop is effective before any later
 * send is even attempted. Matching is on the whole normalized
 * body — a sentence containing "stop" is a message, not an
 * opt-out.
 */
export function whatsappKeywordKind(body: string): 'stop' | 'start' | null {
  const normalized = String(body ?? '')
    .trim()
    .toLowerCase()
    .replace(/[.!]+$/g, '')
  if (!normalized || /\s/.test(normalized)) return null
  if (STOP_KEYWORDS.has(normalized)) return 'stop'
  if (START_KEYWORDS.has(normalized)) return 'start'
  return null
}

/** Count the positional {{n}} parameters a template body declares. */
export function templateParameterCount(bodyText: string): number {
  const matches = String(bodyText ?? '').match(/\{\{\s*(\d+)\s*\}\}/g) ?? []
  if (!matches.length) return 0
  const indices = matches.map((match) => Number(match.replace(/\D/g, '')))
  return Math.max(...indices)
}

/**
 * Render a template body with positional parameters for the
 * honest projected copy of a sent template. A parameter the
 * send did not supply stays visible as its placeholder — the
 * projection never invents text the provider did not confirm.
 */
export function renderTemplateBody(bodyText: string, parameters: readonly string[]): string {
  return String(bodyText ?? '').replace(/\{\{\s*(\d+)\s*\}\}/g, (whole, index: string) => {
    const value = parameters[Number(index) - 1]
    return typeof value === 'string' ? value : whole
  })
}

export type WhatsAppBillable =
  | { billable: false; category: 'service-reply'; estimatedUsd: 0; reason: string }
  | {
      billable: true
      category: 'service-reply' | 'template-message'
      estimatedUsd: number
      reason: string
    }

/**
 * Billable classification for one WhatsApp send (pre-clear #5):
 * - a template message is always a paid send at the template
 *   rate;
 * - a free-form service reply is free while the number is
 *   inside its monthly free tier (the first
 *   WHATSAPP_FREE_SERVICE_REPLIES_PER_MONTH delivered service
 *   replies), and a paid send at the service rate past it.
 * `monthServiceReplies` counts this account's already-committed
 * service replies in the current month (the ledger's count).
 */
export function classifyWhatsAppBillable(input: {
  kind: 'template' | 'service-reply'
  monthServiceReplies: number
  templateRateUsd?: number
  serviceRateUsd?: number
}): WhatsAppBillable {
  if (input.kind === 'template')
    return {
      billable: true,
      category: 'template-message',
      estimatedUsd: input.templateRateUsd ?? WHATSAPP_DEFAULT_TEMPLATE_RATE_USD,
      reason: 'Template messages are always per-message charges.',
    }
  if (input.monthServiceReplies < WHATSAPP_FREE_SERVICE_REPLIES_PER_MONTH)
    return {
      billable: false,
      category: 'service-reply',
      estimatedUsd: 0,
      reason: `Inside the monthly free tier (${input.monthServiceReplies}/${WHATSAPP_FREE_SERVICE_REPLIES_PER_MONTH} service replies used).`,
    }
  return {
    billable: true,
    category: 'service-reply',
    estimatedUsd: input.serviceRateUsd ?? WHATSAPP_DEFAULT_SERVICE_RATE_USD,
    reason: `Past the monthly free tier of ${WHATSAPP_FREE_SERVICE_REPLIES_PER_MONTH} service replies.`,
  }
}
