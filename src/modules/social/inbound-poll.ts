import { queueJobGuarded } from '../operations/job-admission'
/* eslint-disable @typescript-eslint/no-explicit-any -- Payload relationship normalization at the runtime boundary */
import type { Payload } from 'payload'

import { ingestPolledItems, type NormalizedInboundItem } from './inbound'
import { readReleaseSettingsRow, settingsFromRow } from './release'

/**
 * SOI-02 — bounded polling fallback (charter §7 SOI-02, CONTRACTS
 * §6, THREAT-MODEL #4).
 *
 * Polling is the universal sovereign baseline under the owner's Q3
 * hybrid ruling (2026-12-17): it works on any install with no public
 * callback and no shared app. The engine's discipline is the
 * contract:
 *   - a checkpoint advances ONLY after the page's envelopes are
 *     durably written (a failed page never advances it);
 *   - pages re-read an overlap window behind the watermark, and the
 *     two dedupe layers make the replay safe;
 *   - failures back off exponentially with jitter, honor
 *     `Retry-After`, and never retry-storm;
 *   - per-day quota caps stop the stream until tomorrow instead of
 *     burning provider quota or money;
 *   - revoked/expired accounts stop, visibly;
 *   - scheduling is fair: the sweep takes the most-overdue
 *     checkpoints first, bounded per run. The jobs admission hook is
 *     NOT cited as a safeguard (THREAT-MODEL #4) — the bounds live
 *     here.
 *
 * Provider page-fetchers are registered by the adapter tranches
 * (SOI-03/04) beside their publish surfaces; SOI-02 ships the engine
 * and the registry.
 */

export type InboundPollPage = {
  items: NormalizedInboundItem[]
  nextCursor?: string
  /** True when this page completes a full pass over the stream. */
  complete?: boolean
  retryAfterSeconds?: number
}

export type InboundPollSource = {
  network: string
  stream: string
  fetchPage(input: {
    account: any
    cursor?: string
    sinceWatermark?: string
    overlapSeconds: number
  }): Promise<InboundPollPage>
}

const sources = new Map<string, InboundPollSource>()
const sourceKey = (network: string, stream: string) => `${network}:${stream}`

export const registerInboundPollSource = (source: InboundPollSource): void => {
  sources.set(sourceKey(source.network, source.stream), source)
}
export const inboundPollSourceFor = (network: string, stream: string): InboundPollSource | null =>
  sources.get(sourceKey(network, stream)) ?? null

export const POLL_DEFAULTS = {
  intervalMs: 5 * 60 * 1000,
  maxPagesPerRun: 10,
  maxEventsPerDay: 5000,
  leaseMs: 120 * 1000,
  baseBackoffMs: 30 * 1000,
  maxBackoffMs: 30 * 60 * 1000,
} as const

/** Exponential backoff with bounded jitter; `Retry-After` always wins when longer. */
export function pollBackoffMs(
  attempt: number,
  retryAfterSeconds?: number,
  random: () => number = Math.random,
): number {
  const exponential = Math.min(
    POLL_DEFAULTS.maxBackoffMs,
    POLL_DEFAULTS.baseBackoffMs * 2 ** Math.max(0, attempt - 1),
  )
  const jittered = Math.round(exponential * (0.75 + random() * 0.5))
  const retryAfterMs = (retryAfterSeconds ?? 0) * 1000
  return Math.max(jittered, retryAfterMs)
}

const id = (value: any): string => String(value?.id ?? value ?? '')
const record = (value: unknown): Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {}

const dayKey = (date: Date): string => date.toISOString().slice(0, 10)

export type PollRunResult = {
  status: 'polled' | 'locked' | 'revoked' | 'quota-capped' | 'backoff' | 'unsupported' | 'disabled'
  pages: number
  ingested: number
  duplicates: number
  reason?: string
}

export async function runSocialInboundPoll(
  payload: Payload,
  input: { accountId: string; stream: string; workerId: string; now?: Date },
): Promise<PollRunResult> {
  const now = input.now ?? new Date()
  const account: any = await payload.findByID({
    collection: 'social-accounts',
    id: input.accountId,
    depth: 0,
    overrideAccess: true,
  })
  if (!account) throw new Error('Social account not found.')

  let checkpoint: any = (
    await payload.find({
      collection: 'social-sync-checkpoints',
      where: {
        and: [{ account: { equals: account.id } }, { stream: { equals: input.stream } }],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
  ).docs[0]
  if (!checkpoint) {
    checkpoint = await payload.create({
      collection: 'social-sync-checkpoints',
      data: {
        site: id(account.site),
        account: account.id,
        stream: input.stream,
        overlapSeconds: 300,
        quotaState: {},
        backlog: 0,
        status: 'idle',
        retentionCategory: 'operational',
      } as never,
      overrideAccess: true,
    })
  }
  if (checkpoint.status === 'disabled')
    return { status: 'disabled', pages: 0, ingested: 0, duplicates: 0 }

  // Revoked accounts stop (THREAT-MODEL): no fetch is attempted and
  // the stop is visible on the checkpoint, never silent.
  const health = String(account.credentialHealth ?? 'not-configured')
  const expired =
    typeof account.credentialExpiresAt === 'string' &&
    Date.parse(account.credentialExpiresAt) <= now.getTime()
  if (health === 'revoked' || health === 'expired' || expired) {
    await payload.update({
      collection: 'social-sync-checkpoints',
      id: checkpoint.id,
      data: {
        status: 'revoked',
        leaseOwner: null,
        leaseUntil: null,
        lastError: {
          kind: 'reconnect-required',
          message: `Credential health is ${expired ? 'expired' : health}; polling stopped until the account is reconnected.`,
        },
      } as never,
      overrideAccess: true,
    })
    return { status: 'revoked', pages: 0, ingested: 0, duplicates: 0 }
  }

  // Lease: one poller per stream. A live lease held by someone else
  // is a skip, not a failure.
  if (
    checkpoint.leaseUntil &&
    Date.parse(checkpoint.leaseUntil) > now.getTime() &&
    checkpoint.leaseOwner &&
    checkpoint.leaseOwner !== input.workerId
  )
    return { status: 'locked', pages: 0, ingested: 0, duplicates: 0 }

  const quota = record(checkpoint.quotaState)
  const today = dayKey(now)
  const usedToday = quota.day === today ? Number(quota.events ?? 0) : 0
  if (usedToday >= POLL_DEFAULTS.maxEventsPerDay) {
    const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000)
    tomorrow.setUTCHours(0, 5, 0, 0)
    await payload.update({
      collection: 'social-sync-checkpoints',
      id: checkpoint.id,
      data: {
        status: 'backoff',
        nextRunAt: tomorrow.toISOString(),
        lastError: {
          kind: 'quota',
          message: `Daily inbound cap of ${POLL_DEFAULTS.maxEventsPerDay} events reached; polling resumes tomorrow.`,
        },
      } as never,
      overrideAccess: true,
    })
    return { status: 'quota-capped', pages: 0, ingested: 0, duplicates: 0 }
  }

  const source = inboundPollSourceFor(String(account.network), input.stream)
  if (!source) {
    await payload.update({
      collection: 'social-sync-checkpoints',
      id: checkpoint.id,
      data: {
        status: 'stalled',
        lastError: {
          kind: 'unsupported',
          message: `No polling source is registered for ${String(account.network)}/${input.stream} yet; its adapter tranche (SOI-03/04) registers it. The checkpoint is durable and visible, not silently current.`,
        },
      } as never,
      overrideAccess: true,
    })
    return { status: 'unsupported', pages: 0, ingested: 0, duplicates: 0 }
  }

  await payload.update({
    collection: 'social-sync-checkpoints',
    id: checkpoint.id,
    data: {
      status: 'running',
      leaseOwner: input.workerId,
      leaseUntil: new Date(now.getTime() + POLL_DEFAULTS.leaseMs).toISOString(),
    } as never,
    overrideAccess: true,
  })

  let cursor: string | undefined = checkpoint.cursor ?? undefined
  let pages = 0
  let ingested = 0
  let duplicates = 0
  let eventsToday = usedToday
  try {
    while (pages < POLL_DEFAULTS.maxPagesPerRun) {
      const page = await source.fetchPage({
        account,
        cursor,
        sinceWatermark: checkpoint.watermarkAt ?? undefined,
        overlapSeconds: Number(checkpoint.overlapSeconds ?? 300),
      })
      // Durable writes FIRST; the checkpoint moves only after they land.
      const result = await ingestPolledItems(payload, {
        account,
        stream: input.stream,
        items: page.items,
        now,
      })
      ingested += result.envelopeIds.length
      duplicates += result.duplicates
      eventsToday += page.items.length
      cursor = page.nextCursor ?? cursor
      const watermark = page.items.reduce<string | undefined>(
        (latest, item) =>
          !latest || Date.parse(item.remoteAt) > Date.parse(latest) ? item.remoteAt : latest,
        checkpoint.watermarkAt ?? undefined,
      )
      await payload.update({
        collection: 'social-sync-checkpoints',
        id: checkpoint.id,
        data: {
          cursor: cursor ?? null,
          watermarkAt: watermark ?? checkpoint.watermarkAt ?? null,
          quotaState: { day: today, events: eventsToday },
          lastSuccessAt: now.toISOString(),
          ...(page.complete ? { lastCompleteCoverageAt: now.toISOString() } : {}),
          backlog: page.nextCursor ? 1 : 0,
        } as never,
        overrideAccess: true,
      })
      pages += 1
      if (!page.nextCursor) break
      if (eventsToday >= POLL_DEFAULTS.maxEventsPerDay) break
    }
  } catch (error) {
    // A failed page never advances the checkpoint: cursor/watermark
    // were only written after successful pages above. Back off with
    // jitter and record the error; no retry storm.
    const retryAfterSeconds =
      typeof (error as any)?.retryAfterSeconds === 'number'
        ? (error as any).retryAfterSeconds
        : undefined
    const attempts = Number(quota.failures ?? 0) + 1
    const delay = pollBackoffMs(attempts, retryAfterSeconds)
    await payload.update({
      collection: 'social-sync-checkpoints',
      id: checkpoint.id,
      data: {
        status: 'backoff',
        leaseOwner: null,
        leaseUntil: null,
        nextRunAt: new Date(now.getTime() + delay).toISOString(),
        quotaState: { ...quota, day: today, events: eventsToday, failures: attempts },
        lastError: {
          kind: 'poll-failed',
          message: error instanceof Error ? error.message : String(error),
          retryAfterSeconds,
          backoffMs: delay,
        },
      } as never,
      overrideAccess: true,
    })
    return { status: 'backoff', pages, ingested, duplicates }
  }

  // SOI-12: the account schedule. The next run is stamped from
  // the site's administrator poll interval (release settings);
  // a site without a row gets the runtime default, exactly as
  // SOI-02 shipped it.
  const accountSiteId = String(
    typeof account.site === 'object' && account.site ? account.site.id : (account.site ?? ''),
  )
  const releaseRow = accountSiteId ? await readReleaseSettingsRow(payload, accountSiteId) : null
  const intervalMs =
    settingsFromRow(releaseRow, accountSiteId).inboundPollIntervalMinutes * 60 * 1000
  await payload.update({
    collection: 'social-sync-checkpoints',
    id: checkpoint.id,
    data: {
      status: 'idle',
      leaseOwner: null,
      leaseUntil: null,
      nextRunAt: new Date(now.getTime() + intervalMs).toISOString(),
      quotaState: { day: today, events: eventsToday, failures: 0 },
      lastError: null,
    } as never,
    overrideAccess: true,
  })
  return { status: 'polled', pages, ingested, duplicates }
}

/**
 * Fair sweep: the most-overdue due checkpoints first, bounded per
 * run, each queued as its own poll job so one slow account never
 * blocks the others.
 */
export async function sweepDueSocialInboundPolls(
  payload: Payload,
  input: { now?: Date; limit?: number } = {},
): Promise<{ queued: number }> {
  const now = input.now ?? new Date()
  const due: any = await payload.find({
    collection: 'social-sync-checkpoints',
    where: {
      and: [{ status: { in: ['idle', 'backoff', 'stalled'] } }],
    },
    limit: 200,
    depth: 0,
    overrideAccess: true,
    sort: 'nextRunAt',
  })
  const limit = input.limit ?? 20
  let queued = 0
  for (const checkpoint of due.docs) {
    if (queued >= limit) break
    if (checkpoint.nextRunAt && Date.parse(checkpoint.nextRunAt) > now.getTime()) continue
    await queueJobGuarded(payload, {
      task: 'social-inbound-poll',
      queue: 'operations',
      input: { accountId: id(checkpoint.account), stream: String(checkpoint.stream) },
    })
    queued += 1
  }
  return { queued }
}
