import { queueJobGuarded } from '../operations/job-admission'
import { jobsQueueScheduleGuard } from '../operations/job-admission'
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { TaskConfig } from 'payload'
import {
  checkRecipientQuietHours,
  hasTelecomConsent,
  queueTelecomCampaignDeliveries,
} from './service'
import { deterministicTelecomEmulator } from './emulator'
import { disabledTelecomAdapter, type MessagingProviderAdapter } from './delivery'
import { createTwilioTelecomAdapter } from './real-provider'
import { createHttpsmsTelecomAdapter } from './httpsms-provider'
import { messagingHalted } from '../core/messaging-halt'
import { consumeRateLimit, FixedWindowRateLimiter } from '../ai/rate-limit'
import { decryptSecret } from '../social/security'
import { withExecutionLock } from '../operations/execution-lock'
import { eventNotificationEnabled } from '../community/event-notification-preferences'

type DeliveryInput = { deliveryId: string }
type Doc = Record<string, any>

/**
 * HARD-03 / RC4-07 req 1: a provider secret may be supplied encrypted as
 * `<NAME>_ENC` holding `'enc:' + encryptSecret(secret)` (AES-256-GCM
 * envelope from ../social/security). The _ENC form takes precedence over
 * the plaintext var, and any decryption error fails closed: the secret
 * resolves to undefined so the caller falls back to the disabled adapter
 * — never to the plaintext var, which may be stale or attacker-planted
 * alongside a tampered envelope.
 */
function resolveTelecomSecret(
  env: Record<string, string | undefined>,
  encName: string,
  plainName: string,
): string | undefined {
  const encrypted = env[encName]
  if (encrypted) {
    try {
      return decryptSecret(encrypted.startsWith('enc:') ? encrypted.slice(4) : encrypted)
    } catch {
      return undefined
    }
  }
  return env[plainName]
}

/** HARD-03: per-recipient daily cap for marketing telecom sends. */
export function telecomMarketingRecipientDailyCap(
  env: Record<string, string | undefined> = process.env,
): number {
  const parsed = Number.parseInt(env.TELECOM_MARKETING_RECIPIENT_DAILY_CAP ?? '', 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 6
}

/**
 * The provider rate limit is enforced through the atomic DB limiter
 * (consumeRateLimit). Non-database Payload doubles (contract tests, the
 * same convention as withExecutionLock) have no pool and no cross-process
 * window to share, so they fall back to the in-memory limiter exported
 * from the same module; production payloads always carry a pool.
 */
const telecomFallbackRateLimiter = new FixedWindowRateLimiter()

async function consumeTelecomRateLimit(
  payload: any,
  scopeKey: string,
  limitPerMinute: number,
): Promise<boolean> {
  if ((payload?.db as { pool?: unknown } | undefined)?.pool) {
    return consumeRateLimit(payload, scopeKey, limitPerMinute)
  }
  return telecomFallbackRateLimiter.consume(scopeKey, limitPerMinute)
}

export function selectTelecomAdapter(): MessagingProviderAdapter {
  const env = process.env
  // RC4-07: the cross-channel kill switch wins over every mode.
  if (messagingHalted(env)) return disabledTelecomAdapter
  const mode = env.TELECOM_MODE || 'disabled'

  if (mode === 'development' || mode === 'emulator') {
    return deterministicTelecomEmulator
  }

  if (mode === 'real' || mode === 'twilio') {
    const authToken = resolveTelecomSecret(env, 'TWILIO_AUTH_TOKEN_ENC', 'TWILIO_AUTH_TOKEN')
    if (env.TWILIO_ACCOUNT_SID && authToken) {
      return createTwilioTelecomAdapter({
        accountSid: env.TWILIO_ACCOUNT_SID,
        authToken,
        fromNumber: env.TWILIO_FROM_NUMBER,
        messagingServiceSid: env.TWILIO_MESSAGING_SERVICE_SID,
        allowOutboundLiveSend: env.TELECOM_ALLOW_OUTBOUND === 'true',
      })
    }
  }

  if (mode === 'httpsms') {
    const apiKey = resolveTelecomSecret(env, 'HTTPSMS_API_KEY_ENC', 'HTTPSMS_API_KEY')
    if (apiKey) {
      return createHttpsmsTelecomAdapter({
        apiKey,
        fromNumber: env.HTTPSMS_FROM_NUMBER,
        apiBaseUrl: env.HTTPSMS_API_BASE_URL,
        allowOutboundLiveSend: env.TELECOM_ALLOW_OUTBOUND === 'true',
      })
    }
  }

  return disabledTelecomAdapter
}

export type TelecomProviderTruth = {
  /** The provider mode actually in force, from TELECOM_MODE — never inferred from credentials alone. */
  mode: 'disabled' | 'emulator' | 'live'
  /** The adapter id that will actually carry (or refuse) the next send. */
  provider: string
  status: 'healthy' | 'degraded' | 'disabled'
  /** Display name that states plainly whether sends are live, simulated or off. */
  name: string
  /** True only when a live provider is selected AND outbound live sending is explicitly allowed. */
  outboundAllowed: boolean
  /** Routes derived from the selected adapter's declared contract — never a hardcoded list. */
  routesActive: string[]
}

/**
 * RC3-19 (#31): the operator surface must display the telecom truth —
 * which provider mode is actually selected, whether sends are live or
 * simulated, and which routes that provider really declares. Before
 * this, the command center hardcoded `routesActive: ['SMS-GSM7',
 * 'SMS-UCS2', 'RCS-Jibe']` and guessed status from Twilio credentials
 * alone, so it claimed RCS routes in every mode, including disabled.
 */
export function telecomProviderTruth(): TelecomProviderTruth {
  const env = process.env
  const mode = env.TELECOM_MODE || 'disabled'
  const adapter = selectTelecomAdapter()
  if (adapter.id === 'disabled-telecom') {
    return {
      mode: 'disabled',
      provider: adapter.id,
      status: 'disabled',
      name: messagingHalted(env)
        ? 'Outbound messaging halted by the operator kill switch (MESSAGING_HALT) — no SMS/RCS sends'
        : 'Telecom disabled — no provider configured for this environment',
      outboundAllowed: false,
      routesActive: [],
    }
  }
  if (adapter.id === 'telecom-emulator') {
    return {
      mode: 'emulator',
      provider: adapter.id,
      status: 'degraded',
      name: 'Deterministic telecom emulator — simulated sends only, no live carrier',
      outboundAllowed: false,
      routesActive: adapter.contract.channels.map(
        (channel) => `${channel.toUpperCase()} (emulated)`,
      ),
    }
  }
  if (adapter.id === 'httpsms-telecom') {
    const outboundAllowed = mode === 'httpsms' && env.TELECOM_ALLOW_OUTBOUND === 'true'
    return {
      mode: 'live',
      provider: adapter.id,
      // Same honesty rule as Twilio below: configured is not verified.
      status: 'degraded',
      // The Firebase caveat rides the operator surface, not just the
      // docs: the phone is woken through Google Firebase Cloud
      // Messaging even when the httpSMS server is self-hosted, so this
      // rail is never presented as fully sovereign.
      name: outboundAllowed
        ? 'httpSMS — SMS via your own Android phone and SIM, live sends allowed (phone is woken via Firebase Cloud Messaging; not fully sovereign)'
        : 'httpSMS — SMS via your own Android phone and SIM, live sends not allowed (TELECOM_ALLOW_OUTBOUND is not true; phone is woken via Firebase Cloud Messaging when sends are on)',
      outboundAllowed,
      routesActive: adapter.contract.channels.map((channel) => channel.toUpperCase()),
    }
  }
  const outboundAllowed =
    (mode === 'real' || mode === 'twilio') && env.TELECOM_ALLOW_OUTBOUND === 'true'
  return {
    mode: 'live',
    provider: adapter.id,
    // Configured is not the same as verified: the adapter's live health
    // is not probed from the operator surface, so the honest status is
    // degraded (present, unverified), never healthy.
    status: 'degraded',
    name: outboundAllowed
      ? 'Twilio Telecom — live carrier sends allowed'
      : 'Twilio Telecom — configured, live sends not allowed (TELECOM_ALLOW_OUTBOUND is not true)',
    outboundAllowed,
    routesActive: adapter.contract.channels.map((channel) => channel.toUpperCase()),
  }
}

export const telecomDeliveryTask = {
  slug: 'audience-telecom-delivery',
  label: 'Audience telecom delivery',
  inputSchema: [{ name: 'deliveryId', type: 'text', required: true }],
  outputSchema: [],
  retries: { attempts: 3, backoff: { delay: 1000, type: 'exponential' } },
  concurrency: ({ input }: { input: DeliveryInput }) => `audience.telecom:${input.deliveryId}`,
  handler: async ({ input, req }: { input: DeliveryInput; req: any }) => {
    return withExecutionLock(req.payload, `telecom:${input.deliveryId}`, async () => {
      const delivery = (await req.payload.findByID({
        collection: 'telecom-deliveries',
        id: input.deliveryId,
        depth: 1,
        overrideAccess: true,
      })) as Doc

      if (
        !delivery ||
        ['accepted', 'sent', 'delivered', 'cancelled', 'failed', 'manual-review'].includes(
          delivery.status,
        )
      ) {
        return { output: {} }
      }

      if (delivery.status === 'sending') {
        await req.payload.update({
          collection: 'telecom-deliveries',
          id: delivery.id,
          data: {
            status: 'unknown',
            outcome: {
              code: 'interrupted-send',
              message: 'Provider acceptance is uncertain; reconcile before retrying.',
            },
          },
          overrideAccess: true,
        })
        return { output: {} }
      }
      if (delivery.scheduledFor && Date.parse(delivery.scheduledFor) > Date.now())
        return { output: {} }
      const message = delivery.message as Doc
      const snapshot = (delivery.messageSnapshot as Doc | undefined) ?? message
      const purpose = String(snapshot.purpose || 'marketing')
      const phoneHash = String(delivery.recipientPhoneHash)
      const siteId =
        (typeof delivery.site === 'object' && delivery.site !== null
          ? String((delivery.site as Doc).id ?? delivery.site)
          : delivery.site
            ? String(delivery.site)
            : undefined) ??
        (typeof message?.site === 'object' && message?.site !== null
          ? String((message.site as Doc).id ?? message.site)
          : message?.site
            ? String(message.site)
            : 'site-1')

      // 1. Send-Time Safety Invariant: Check if suppressed (STOP race condition!)
      const isSuppressed = await req.payload.find({
        collection: 'suppressions',
        where: {
          site: { equals: siteId },
          emailHash: { equals: phoneHash },
        },
        limit: 1,
        overrideAccess: true,
      })

      if (isSuppressed.docs.length > 0) {
        await req.payload.update({
          collection: 'telecom-deliveries',
          id: delivery.id,
          data: {
            status: 'cancelled',
            outcome: {
              code: 'suppressed-before-send',
              governingSuppression: isSuppressed.docs[0],
            },
          },
          overrideAccess: true,
        })
        return { output: {} }
      }

      // 2. Send-Time Safety Invariant: Check active purpose consent
      const hasConsent = await hasTelecomConsent(req.payload, {
        siteId,
        subscriberId: delivery.subscriber
          ? String(delivery.subscriber.id ?? delivery.subscriber)
          : undefined,
        phoneHash,
        purpose,
      })

      if (!hasConsent) {
        await req.payload.update({
          collection: 'telecom-deliveries',
          id: delivery.id,
          data: {
            status: 'cancelled',
            outcome: {
              code: 'missing_consent',
              message:
                'Active purpose-specific telecom consent is missing or withdrawn at send time.',
            },
          },
          overrideAccess: true,
        })
        return { output: {} }
      }

      // 3. Send-Time Quiet Hours Re-check
      const subscriber = delivery.subscriber as Doc | undefined
      const memberId = subscriber?.member
        ? String(subscriber.member.id ?? subscriber.member)
        : undefined
      if (
        snapshot.notificationKind &&
        (!memberId ||
          !(await eventNotificationEnabled(
            req.payload,
            memberId,
            String(snapshot.notificationKind),
          )))
      ) {
        await req.payload.update({
          collection: 'telecom-deliveries',
          id: delivery.id,
          data: { status: 'cancelled', outcome: { code: 'event-preference-disabled' } },
          overrideAccess: true,
        })
        return { output: {} }
      }
      const profiles = memberId
        ? await req.payload.find({
            collection: 'profiles',
            where: { member: { equals: memberId } },
            limit: 1,
            depth: 0,
            overrideAccess: true,
          })
        : null
      const quietEval = checkRecipientQuietHours({
        currentTime: new Date(),
        recipientTimezone: profiles?.docs[0]?.timeZone ?? subscriber?.timezone,
        siteTimezone: 'UTC',
        isExemptPurpose: purpose === 'transactional' || purpose === 'alerts',
      })

      if (quietEval.isQuiet && quietEval.delayedUntil) {
        await req.payload.update({
          collection: 'telecom-deliveries',
          id: delivery.id,
          data: {
            status: 'queued',
            scheduledFor: quietEval.delayedUntil.toISOString(),
            quietHoursDelayedUntil: quietEval.delayedUntil.toISOString(),
            outcome: {
              code: 'quiet_hours_delayed',
              rescheduledUntil: quietEval.delayedUntil.toISOString(),
              timezone: quietEval.resolvedTimezone,
            },
          },
          overrideAccess: true,
        })
        await queueJobGuarded(req.payload, {
          task: 'audience-telecom-delivery',
          input: { deliveryId: String(delivery.id) },
          queue: 'operations',
          waitUntil: quietEval.delayedUntil,
        })
        return { output: {} }
      }

      // 4. Select Adapter
      const adapter = selectTelecomAdapter()

      // 5. Unknown outcome reconciliation: Do not blindly retry across transports
      if (delivery.status === 'unknown') {
        if (!delivery.provider || delivery.provider !== adapter.id) return { output: {} }
        const reconciled = await adapter.reconcile?.({
          idempotencyKey: delivery.idempotencyKey,
          providerMessageId: delivery.providerMessageId,
        })
        if (!reconciled?.ok) return { output: {} }

        await req.payload.update({
          collection: 'telecom-deliveries',
          id: delivery.id,
          data: {
            status: 'accepted',
            provider: reconciled.provider,
            providerMessageId: reconciled.providerMessageId,
            deliveryPath: reconciled.deliveryPath,
            outcome: { ...(delivery.outcome ?? {}), reconciledAt: new Date().toISOString() },
          },
          overrideAccess: true,
        })
        return { output: {} }
      }

      // 5b. HARD-03 REQ-2: sender readiness gate. Every adapter declares
      // senderReadiness but nothing consulted it, so a delivery could be
      // dispatched from an unconfigured or carrier-blocked sender and
      // fail opaquely at the provider. 'unconfigured' and
      // 'carrier-blocked' are terminal: persist 'failed' and return
      // without sending or throwing (no job retry can fix them).
      // 'ready' and 'degraded' proceed — the live adapters honestly
      // report 'degraded' (registration pending) once configured, so
      // gating on 'ready' alone would block every real send.
      const sender = { from: String(snapshot.from || 'Renegade'), type: 'longcode' as const }
      const readiness = await adapter.senderReadiness(sender)
      if (readiness.status === 'unconfigured' || readiness.status === 'carrier-blocked') {
        await req.payload.update({
          collection: 'telecom-deliveries',
          id: delivery.id,
          data: {
            status: 'failed',
            outcome: {
              code: 'sender_not_ready',
              readinessStatus: readiness.status,
              reason: readiness.reason ?? null,
            },
          },
          overrideAccess: true,
        })
        return { output: {} }
      }

      // 5c. HARD-03 REQ-8: per-recipient frequency cap for marketing
      // sends — at most `cap` accepted/sent/delivered messages to the
      // same phone hash on this site in a rolling 24h window.
      // Transactional and alerts purposes are exempt: they are
      // user-initiated or expected traffic (codes, receipts, alarms),
      // not campaign volume a recipient never asked to throttle.
      if (purpose === 'marketing') {
        const cap = telecomMarketingRecipientDailyCap()
        const windowStart = new Date(Date.now() - 24 * 3_600_000).toISOString()
        const recent = await req.payload.find({
          collection: 'telecom-deliveries',
          where: {
            site: { equals: siteId },
            recipientPhoneHash: { equals: phoneHash },
            status: { in: ['accepted', 'sent', 'delivered'] },
            acceptedAt: { greater_than: windowStart },
          },
          limit: 1,
          depth: 0,
          overrideAccess: true,
        })
        const sentInWindow = Number(recent.totalDocs ?? recent.docs?.length ?? 0)
        if (sentInWindow >= cap) {
          await req.payload.update({
            collection: 'telecom-deliveries',
            id: delivery.id,
            data: {
              status: 'failed',
              outcome: {
                code: 'frequency_cap_exceeded',
                sentInWindow,
                cap,
                windowHours: 24,
              },
            },
            overrideAccess: true,
          })
          return { output: {} }
        }
      }

      // 5d. HARD-03 REQ-3: enforce the adapter's declared provider rate
      // limit (contracts rateLimits.messagesPerSecond) through the
      // atomic DB limiter, scoped per provider + site. The limiter's
      // fixed one-minute windows make maxBurst advisory only: a window
      // may burst up to the per-minute cap, which is exactly the
      // declared messagesPerSecond budget enforced atomically across
      // processes. On refusal, mirror the quiet-hours deferral: stay
      // 'queued', reschedule to the start of the next minute + 2s, and
      // re-queue the job instead of dropping or failing the delivery.
      const messagesPerSecond = adapter.contract.rateLimits.messagesPerSecond
      if (messagesPerSecond > 0) {
        const limitPerMinute = messagesPerSecond * 60
        const allowed = await consumeTelecomRateLimit(
          req.payload,
          `telecom:${adapter.id}:${siteId}`,
          limitPerMinute,
        )
        if (!allowed) {
          const nowMs = Date.now()
          const scheduledFor = new Date(Math.floor(nowMs / 60_000) * 60_000 + 60_000 + 2_000)
          await req.payload.update({
            collection: 'telecom-deliveries',
            id: delivery.id,
            data: {
              status: 'queued',
              scheduledFor: scheduledFor.toISOString(),
              outcome: {
                code: 'provider_rate_limited',
                provider: adapter.id,
                limitPerMinute,
              },
            },
            overrideAccess: true,
          })
          await queueJobGuarded(req.payload, {
            task: 'audience-telecom-delivery',
            input: { deliveryId: String(delivery.id) },
            queue: 'operations',
            waitUntil: scheduledFor,
          })
          return { output: {} }
        }
      }

      // 6. Transition to sending
      await req.payload.update({
        collection: 'telecom-deliveries',
        id: delivery.id,
        data: {
          status: 'sending',
          provider: adapter.id,
          attempts: Number(delivery.attempts || 0) + 1,
        },
        overrideAccess: true,
      })

      // 7. Dispatch via adapter
      const result = await adapter.send({
        from: String(snapshot.from || 'Renegade'),
        to: delivery.recipientPhone,
        text: String(snapshot.body || ''),
        channel: delivery.channel ?? snapshot.channel ?? 'sms',
        idempotencyKey: delivery.idempotencyKey,
        purpose: purpose as any,
        rcs: snapshot.rcsContent,
        fallbackPolicy: snapshot.fallbackPolicy,
        fallbackSmsBody: snapshot.fallbackSmsBody,
      })

      // 8. Process send result
      if (result.ok) {
        await req.payload.update({
          collection: 'telecom-deliveries',
          id: delivery.id,
          data: {
            status: 'accepted',
            provider: result.provider,
            providerMessageId: result.providerMessageId,
            deliveryPath: result.deliveryPath,
            segments: result.segments,
            acceptedAt: new Date().toISOString(),
            actualCost: result.estimatedCost,
            outcome: {
              acceptedAt: new Date().toISOString(),
              delivery: 'not-observed',
              senderReadiness: readiness.status,
              ...(readiness.registrationStatus
                ? { registrationStatus: readiness.registrationStatus }
                : {}),
            },
          },
          overrideAccess: true,
        })
        return { output: {} }
      }

      // Handle failure
      const failureKind = result.failure.kind
      const nextStatus =
        failureKind === 'unknown'
          ? 'unknown'
          : result.failure.code === 'capability_mismatch'
            ? 'manual-review'
            : failureKind === 'permanent'
              ? 'failed'
              : 'queued'

      await req.payload.update({
        collection: 'telecom-deliveries',
        id: delivery.id,
        data: {
          status: nextStatus,
          provider: result.provider,
          outcome: {
            code: result.failure.code,
            message: result.failure.message,
            retryable: failureKind === 'retryable',
            ...(failureKind === 'retryable'
              ? {
                  nextAttemptAt: new Date(
                    Date.now() + Math.min(3_600_000, 1_000 * 2 ** Number(delivery.attempts || 0)),
                  ).toISOString(),
                }
              : {}),
          },
        },
        overrideAccess: true,
      })

      if (failureKind === 'retryable') {
        throw new Error(`Telecom delivery retryable: ${result.failure.code}`)
      }

      return { output: {} }
    })
  },
} as unknown as TaskConfig

export const telecomDispatchTask = {
  slug: 'audience-telecom-dispatch',
  label: 'Audience telecom dispatch',
  inputSchema: [],
  outputSchema: [],
  retries: { attempts: 3, backoff: { delay: 1000, type: 'exponential' } },
  concurrency: () => 'audience.telecom-dispatch',
  schedule: [
    {
      cron: '*/30 * * * * *',
      queue: 'operations',
      hooks: { beforeSchedule: jobsQueueScheduleGuard },
    },
  ],
  handler: async ({ req }: { req: any }) => {
    const due = await req.payload.find({
      collection: 'telecom-messages',
      where: {
        status: { equals: 'scheduled' },
        scheduledFor: { less_than_equal: new Date().toISOString() },
      },
      limit: 100,
      overrideAccess: true,
    })

    for (const message of due.docs) {
      await queueTelecomCampaignDeliveries(req.payload, message.id)
    }

    return { output: {} }
  },
} as unknown as TaskConfig

export const telecomTasks = [telecomDeliveryTask, telecomDispatchTask]
