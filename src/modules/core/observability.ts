import { log, redact } from './logging'

/**
 * HARD-12 / HC-110: the structured event envelope for operational and
 * security-relevant events.
 *
 * The base logger (`core/logging.ts`) already emits JSON lines with
 * redaction, but every caller invented its own field names, so an
 * operator (or a drill) could not reconstruct "who did what, where,
 * with what outcome" across seams. This module is the contract the
 * plan names: every envelope carries a timestamp, a correlation id, a
 * site when the event is site-scoped, an actor class + id, the
 * operation, the outcome, and a safe error code on failure.
 *
 * Error codes are the only failure detail the envelope accepts: a
 * closed shape (`snake_case`, max 64 chars) that cannot carry a
 * message, a stack, or a secret. Free-form detail goes through
 * `redact()` — the same redactor the base logger uses — so a
 * secret-bearing value in `detail` is stripped before emission, and
 * `detail` keys on the sensitive-key list are refused outright
 * rather than trusted to the redactor.
 */

export type OperationalActorClass =
  | 'staff'
  | 'member'
  | 'system'
  | 'worker'
  | 'operator'
  | 'anonymous'

export type OperationalOutcome = 'succeeded' | 'failed' | 'denied' | 'degraded'

export type OperationalEvent = {
  timestamp: string
  correlationId: string
  siteId: string | null
  actor: { class: OperationalActorClass; id: string | null }
  operation: string
  outcome: OperationalOutcome
  errorCode: string | null
  detail: Record<string, unknown> | null
}

const OPERATION_PATTERN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/
const ERROR_CODE_PATTERN = /^[a-z0-9]+(?:_[a-z0-9]+)*$/
const SENSITIVE_DETAIL_KEY =
  /authorization|bearer|cookie|password|passphrase|secret|token|credential|api[-_]?key|encryption[-_]?key|private[-_]?key|signing[-_]?key|access[-_]?key|session[-_]?key|jwt|email|recipient|card|cvc|iban|ssn/i

let correlationCounter = 0

/** Correlation ids are opaque, unique per process, and safe to print. */
export function newCorrelationId(now = new Date()): string {
  correlationCounter = (correlationCounter + 1) % 1_000_000
  return `op-${now.getTime().toString(36)}-${correlationCounter.toString(36)}-${Math.floor(
    Math.random() * 0xffff,
  ).toString(16)}`
}

export type OperationalEventInput = {
  correlationId?: string
  siteId?: string | null
  actorClass: OperationalActorClass
  actorId?: string | null
  operation: string
  outcome: OperationalOutcome
  errorCode?: string | null
  detail?: Record<string, unknown> | null
  now?: Date
}

/**
 * Build a validated envelope. Throws on a malformed operation or
 * error code — a caller inventing either is a bug, and a loud failure
 * at the seam beats a silently unparseable audit line. `detail` is
 * redacted and stripped of sensitive keys before it is stored.
 */
export function buildOperationalEvent(input: OperationalEventInput): OperationalEvent {
  if (!OPERATION_PATTERN.test(input.operation) || input.operation.length > 128) {
    throw new Error(`Invalid operational event operation: ${input.operation}`)
  }
  if (
    input.errorCode != null &&
    (!ERROR_CODE_PATTERN.test(input.errorCode) || input.errorCode.length > 64)
  ) {
    throw new Error(`Invalid operational event error code: ${input.errorCode}`)
  }
  if (input.outcome !== 'failed' && input.errorCode != null) {
    throw new Error('An operational event error code is only valid on a failed outcome.')
  }
  let detail: Record<string, unknown> | null = null
  if (input.detail) {
    const cleaned: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(input.detail)) {
      if (SENSITIVE_DETAIL_KEY.test(key)) continue
      cleaned[key] = value
    }
    detail = redact(cleaned) as Record<string, unknown>
  }
  return {
    timestamp: (input.now ?? new Date()).toISOString(),
    correlationId: input.correlationId ?? newCorrelationId(input.now),
    siteId: input.siteId ?? null,
    actor: { class: input.actorClass, id: input.actorId ?? null },
    operation: input.operation,
    outcome: input.outcome,
    errorCode: input.errorCode ?? null,
    detail,
  }
}

/** Emit an envelope through the base structured logger. */
export function logOperationalEvent(input: OperationalEventInput): OperationalEvent {
  const event = buildOperationalEvent(input)
  const level =
    event.outcome === 'failed' ? 'error' : event.outcome === 'succeeded' ? 'info' : 'warn'
  log(level, event.operation, {
    correlationId: event.correlationId,
    siteId: event.siteId,
    actorClass: event.actor.class,
    actorId: event.actor.id,
    outcome: event.outcome,
    errorCode: event.errorCode,
    detail: event.detail,
  })
  return event
}
