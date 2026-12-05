/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Payload } from 'payload'
import { assertIanaTimeZone, isInScope, type CalendarProjection } from './contracts'
import { calendarSourceProviders, type CalendarListScope } from './providers'
import { scheduleContentRelease } from '../releases/service'

export { projectRelease } from './providers'

type Doc = Record<string, any>

/** Command router used by drag/drop. It deliberately writes the canonical source, never a view row. */
export async function rescheduleCalendarSource(
  payload: Payload,
  input: {
    entry: CalendarProjection
    startsAt: string
    endsAt?: string | null
    timeZone: string
    actorId: string
    mutationId: string
  },
) {
  assertIanaTimeZone(input.timeZone)
  if (Number.isNaN(new Date(input.startsAt).getTime()))
    throw new Error('Calendar start must be a valid instant.')
  if (input.endsAt && new Date(input.endsAt) < new Date(input.startsAt))
    throw new Error('Calendar end must follow start.')
  if (input.entry.sourceType === 'content-release')
    return scheduleContentRelease(payload, {
      releaseId: input.entry.sourceId,
      scheduledFor: input.startsAt,
      timeZone: input.timeZone,
      actorId: input.actorId,
      idempotencyKey: input.mutationId,
    })
  if (input.entry.sourceType === 'livestream')
    throw new Error('Manage this live event in its theater.')
  const collection =
    input.entry.sourceType === 'social-queue-item' ? 'social-queue-items' : 'calendar-entries'
  const before = (await payload.findByID({
    collection: collection as never,
    id: input.entry.sourceId,
    depth: 0,
    overrideAccess: true,
  })) as Doc
  const updated = await payload.update({
    collection: collection as never,
    id: input.entry.sourceId,
    data:
      collection === 'social-queue-items'
        ? { scheduledFor: input.startsAt, timeZone: input.timeZone }
        : { startsAt: input.startsAt, endsAt: input.endsAt ?? null, timeZone: input.timeZone },
    overrideAccess: true,
  } as never)
  if (collection === 'calendar-entries')
    await payload.create({
      collection: 'calendar-entry-audits',
      data: {
        calendarEntry: input.entry.sourceId,
        action: 'calendar.rescheduled',
        actor: input.actorId,
        before: { startsAt: before.startsAt, endsAt: before.endsAt, timeZone: before.timeZone },
        after: { startsAt: input.startsAt, endsAt: input.endsAt ?? null, timeZone: input.timeZone },
        createdAt: new Date().toISOString(),
      },
      overrideAccess: true,
    } as never)
  return updated
}

// ---------------------------------------------------------------------------
// RC3-17 (#24): the unified calendar readback.
//
// Before this, the only multi-source calendar assembly lived inline in
// the command-center route and covered just editorial jobs + content
// releases — social and newsletter schedules were invisible to it, so
// "one calendar spanning editorial, social, campaign and newsletter"
// was an unproven claim. This service is that single readback.
//
// RC4-03 (Dec 2026): the per-source assemblies now live in
// ./providers.ts behind the CalendarSourceProvider registry — the
// center is the hub and sources plug into it. External calendars (ICS
// subscriptions first, then Google Calendar, then Facebook Events)
// register there without changing this readback's shape. Projections
// reference their source and never copy schedule state — rescheduling
// writes the source (see rescheduleCalendarSource) and the next
// readback reflects it.
// ---------------------------------------------------------------------------

export async function listUnifiedCalendar(
  payload: Payload,
  scope: CalendarListScope,
): Promise<CalendarProjection[]> {
  const from = scope.from ? Date.parse(scope.from) : -Infinity
  const to = scope.to ? Date.parse(scope.to) : Infinity
  if (Number.isNaN(from) || Number.isNaN(to) || to < from) return []
  const hasRange = Boolean(scope.from || scope.to)

  // Providers are isolated: one failing source (e.g. an optional module's
  // tables absent on a fresh install) must not blank every other source's
  // entries. A failed provider contributes no entries and is logged.
  const settled = await Promise.allSettled(
    calendarSourceProviders.map((provider) => provider.list(payload, scope)),
  )
  const perProvider = settled.map((result, index) => {
    if (result.status === 'fulfilled') return result.value
    console.error(
      `[calendar] source provider "${calendarSourceProviders[index]?.id ?? index}" failed; its entries are omitted from this readback.`,
      result.reason,
    )
    return []
  })
  return perProvider
    .flat()
    .filter((entry) => isInScope(entry, scope))
    .map((entry) => ({
      entry,
      instant: entry.startsAt ? Date.parse(entry.startsAt) : NaN,
    }))
    .filter(({ instant }) => !hasRange || (instant >= from && instant <= to))
    .sort((a, b) => {
      if (Number.isNaN(a.instant)) return Number.isNaN(b.instant) ? 0 : 1
      if (Number.isNaN(b.instant)) return -1
      return a.instant - b.instant
    })
    .map(({ entry }) => entry)
}
