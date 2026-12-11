import { logOperationalEvent } from '../core/observability'
import { messagingHalted } from '../core/messaging-halt'
import { dispatchEmailIntent, enqueueEmailIntent } from '../email/outbox'
import {
  assessQueueHistory,
  type QueueDepthSample,
  type QueueHistoryAssessment,
} from './queue-history'

/**
 * HARD-14 / HC-139: queue-alert delivery — the HARD-12 filing.
 *
 * HC-111's queue-history assessments (near-cap, sustained-near-cap,
 * at-cap) were surfaced only where an operator was already looking:
 * the status JSON and the in-app diagnostics. This module delivers
 * them proactively, and it rides the messaging gate — the shipped
 * email-intents outbox — rather than opening a new channel:
 *
 * - The alert is an `admin-alert` intent (traffic class
 *   `operational`, a purpose that already exists in the frozen
 *   purpose-to-class policy), enqueued and dispatched through
 *   `enqueueEmailIntent` / `dispatchEmailIntent`. Adapter selection
 *   inside dispatch honors `MESSAGING_HALT` and the per-mode
 *   disabled adapters, so a halted installation records the alert
 *   intent with the gate's outcome instead of handing anything to a
 *   provider.
 * - Delivery is edge-triggered on the sample history itself, so no
 *   new state is kept: the sampler's newest pass is assessed against
 *   every earlier sample, and an alert goes out only when a queue's
 *   alert level escalates (none → near-cap → sustained-near-cap →
 *   at-cap). A queue parked at the wall does not re-alert every five
 *   minutes; a recovery followed by a new escalation does.
 * - The recipient is the operator's own address, configured through
 *   `OPERATIONS_ALERT_EMAIL`. Unset means no delivery — the
 *   escalation is still written to the HC-110 envelope, degraded,
 *   so the gap is visible rather than silent. There is no default
 *   recipient and no fallback channel.
 * - The intent's idempotency key names the queue, the new alert
 *   level, and the sample that caused the escalation, so a retried
 *   sampler pass re-computes the same transition and the outbox
 *   returns the existing intent instead of sending twice.
 */

export type QueueAlertLevel = QueueHistoryAssessment['alert']

const ALERT_RANK: Record<QueueAlertLevel, number> = {
  none: 0,
  'near-cap': 1,
  'sustained-near-cap': 2,
  'at-cap': 3,
}

export type QueueAlertTransition = {
  queue: string
  from: QueueAlertLevel
  to: QueueAlertLevel
  latestPending: number | null
  cap: number
  latestSampledAt: string | null
}

/** Pure escalation detection between two assessment sets. */
export function queueAlertTransitions(
  previous: readonly QueueHistoryAssessment[],
  current: readonly QueueHistoryAssessment[],
): QueueAlertTransition[] {
  const previousByQueue = new Map(previous.map((entry) => [entry.queue, entry.alert]))
  const transitions: QueueAlertTransition[] = []
  for (const entry of current) {
    const from = previousByQueue.get(entry.queue) ?? 'none'
    if (ALERT_RANK[entry.alert] > ALERT_RANK[from] && entry.alert !== 'none') {
      transitions.push({
        queue: entry.queue,
        from,
        to: entry.alert,
        latestPending: entry.latestPending,
        cap: entry.cap,
        latestSampledAt: entry.latestSampledAt,
      })
    }
  }
  return transitions.sort((a, b) => a.queue.localeCompare(b.queue))
}

/**
 * Split a sample history at the newest sampler pass and assess both
 * sides: current = the full history (so sustained-near-cap can
 * form), previous = the history without the newest pass (so the
 * escalation caused by that pass is the transition).
 */
export function assessQueueAlertTransitions(
  samples: readonly QueueDepthSample[],
  now: Date,
  env: Readonly<Record<string, string | undefined>> = process.env,
): QueueAlertTransition[] {
  if (samples.length === 0) return []
  const latestSampledAt = samples.reduce(
    (max, sample) => (sample.sampledAt > max ? sample.sampledAt : max),
    samples[0].sampledAt,
  )
  const previousSamples = samples.filter((sample) => sample.sampledAt !== latestSampledAt)
  return queueAlertTransitions(
    assessQueueHistory(previousSamples, now, env),
    assessQueueHistory(samples, now, env),
  )
}

type AlertPayload = {
  find: (...args: never[]) => Promise<{ docs: Record<string, unknown>[] }>
  collections?: Record<string, unknown>
}

type AlertDeliveryDeps = {
  enqueue: typeof enqueueEmailIntent
  dispatch: typeof dispatchEmailIntent
}

const defaultDeps: AlertDeliveryDeps = {
  enqueue: enqueueEmailIntent,
  dispatch: dispatchEmailIntent,
}

export type QueueAlertDeliverySummary = {
  transitions: number
  delivered: number
  recipientConfigured: boolean
  halted: boolean
  outcomes: { queue: string; to: QueueAlertLevel; outcome: string }[]
}

const SAMPLE_HISTORY_LIMIT = 500
const ALERT_INTENT_LIFETIME_MS = 24 * 3_600_000

/**
 * One delivery pass, run by the queue-depth sampler after it records
 * a pass. Never throws for configuration or gate states — those are
 * recorded as envelope outcomes; a genuine delivery error is the
 * caller's to log (the sampler treats alert delivery as best-effort
 * and never fails a sampling pass over it).
 */
export async function deliverQueueAlerts(
  payload: AlertPayload,
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
  deps: AlertDeliveryDeps = defaultDeps,
): Promise<QueueAlertDeliverySummary> {
  const halted = messagingHalted(env)
  const summary: QueueAlertDeliverySummary = {
    transitions: 0,
    delivered: 0,
    recipientConfigured: Boolean(env.OPERATIONS_ALERT_EMAIL?.trim()),
    halted,
    outcomes: [],
  }
  if (!payload.collections?.['operations-queue-samples']) return summary
  const found = await payload.find({
    collection: 'operations-queue-samples',
    sort: '-sampledAt',
    limit: SAMPLE_HISTORY_LIMIT,
    depth: 0,
    overrideAccess: true,
  } as never)
  const samples: QueueDepthSample[] = found.docs.map((doc) => ({
    sampledAt: new Date(String(doc.sampledAt)).toISOString(),
    queue: String(doc.queue),
    pending: Number(doc.pending),
    cap: Number(doc.cap),
  }))
  const transitions = assessQueueAlertTransitions(samples, now, env)
  summary.transitions = transitions.length
  if (transitions.length === 0) return summary

  const recipient = env.OPERATIONS_ALERT_EMAIL?.trim()
  if (!recipient) {
    logOperationalEvent({
      actorClass: 'worker',
      operation: 'operations.queue_alert.skipped',
      outcome: 'degraded',
      detail: {
        reason: 'recipient_unconfigured',
        escalations: transitions.map((transition) => `${transition.queue}:${transition.to}`),
      },
    })
    return summary
  }

  for (const transition of transitions) {
    const idempotencyKey = `queue-alert:${transition.queue}:${transition.to}:${transition.latestSampledAt ?? 'unknown'}`
    const intent = (await deps.enqueue(payload as never, {
      purpose: 'admin-alert',
      recipientEmail: recipient,
      subject: `Queue alert: ${transition.queue} is ${transition.to}`,
      payload: {
        text: [
          `Queue "${transition.queue}" escalated from ${transition.from} to ${transition.to}.`,
          `Latest pending: ${transition.latestPending ?? 'unknown'} of cap ${transition.cap}.`,
          `Sampled at: ${transition.latestSampledAt ?? 'unknown'}.`,
          '',
          'Delivered by the Renegade operations queue monitor through the messaging gate.',
        ].join('\n'),
      },
      idempotencyKey,
      expiresAt: new Date(now.getTime() + ALERT_INTENT_LIFETIME_MS),
    })) as unknown as { id: string }
    const outcome = await deps.dispatch(payload as never, String(intent.id))
    summary.outcomes.push({ queue: transition.queue, to: transition.to, outcome })
    if (outcome === 'accepted') summary.delivered++
    logOperationalEvent({
      actorClass: 'worker',
      operation: 'operations.queue_alert.delivered',
      outcome: outcome === 'accepted' ? 'succeeded' : 'degraded',
      detail: {
        queue: transition.queue,
        from: transition.from,
        to: transition.to,
        dispatchOutcome: outcome,
        halted,
      },
    })
  }
  return summary
}
