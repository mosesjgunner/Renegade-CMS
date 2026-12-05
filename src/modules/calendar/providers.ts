/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Payload } from 'payload'
import type { CalendarProjection, CalendarScope } from './contracts'
import { listTheaterCalendar } from '../community/live-events'
import { publicEventOccurrences, type EventRecord } from '../events/contracts'
import { canDiscoverPublic } from '../public/contracts'

type Doc = Record<string, any>
const id = (value: unknown) =>
  typeof value === 'string' ? value : String((value as Doc)?.id ?? '')

export type CalendarListScope = CalendarScope & { from?: string; to?: string; limit?: number }

/**
 * A calendar source provider projects one schedule source into unified
 * CalendarProjections for a site. Projections reference their source and
 * never copy schedule state — rescheduling writes the source (see
 * rescheduleCalendarSource) and the next readback reflects it.
 *
 * This registry is the plug point for external calendars (owner
 * direction, Dec 1 2026: the center is the hub, sources plug into it).
 * A subscribed ICS feed, a Google Calendar, or a Facebook Page's events
 * joins by adding one provider here — the center, the filters, and the
 * reschedule router do not change shape. Providers must be site-scoped:
 * every projection they return carries the requested scope's siteId.
 */
export interface CalendarSourceProvider {
  id: string
  list(payload: Payload, scope: CalendarListScope): Promise<CalendarProjection[]>
}

const findDocs = async (payload: Payload, args: Doc): Promise<Doc[]> =>
  (
    (await payload.find({
      overrideAccess: true,
      ...args,
    } as never)) as unknown as { docs: Doc[] }
  ).docs

export const projectRelease = (release: Doc): CalendarProjection => ({
  id: `content-release:${release.id}`,
  sourceType: 'content-release',
  sourceId: String(release.id),
  siteId: id(release.site),
  publicationId: release.publication ? id(release.publication) : null,
  spaceId: release.space ? id(release.space) : null,
  ownerId: release.owner ? id(release.owner) : null,
  title: String(release.title),
  startsAt: release.scheduledFor ? String(release.scheduledFor) : null,
  timeZone: String(release.timeZone ?? 'UTC'),
  status: String(release.status),
  editHref: `/admin/collections/content-releases/${release.id}`,
})

/** Scheduled article publications (the editorial scheduling engine). */
export const scheduledContentProvider: CalendarSourceProvider = {
  id: 'scheduled-content',
  async list(payload, scope) {
    const jobs = await findDocs(payload, {
      collection: 'scheduled-publish-jobs',
      where: { 'article.content.site': { equals: scope.siteId } },
      depth: 2,
      limit: scope.limit ?? 200,
      sort: 'scheduledFor',
    })
    return jobs.map((job): CalendarProjection => {
      const article = job.article as Doc | undefined
      const content = article?.content as Doc | undefined
      const articleId = id(job.article)
      const revisionSequence = article?.currentRevisionSequence
      return {
        id: `scheduled-publish-job:${job.id}`,
        sourceType: 'content',
        sourceId: String(job.id),
        siteId: scope.siteId,
        publicationId: content?.publication ? id(content.publication) : null,
        spaceId: content?.space ? id(content.space) : null,
        ownerId: null,
        title: content?.title ? String(content.title) : 'Scheduled article',
        startsAt: job.scheduledFor ? String(job.scheduledFor) : null,
        timeZone: String(job.timeZone ?? 'UTC'),
        status: String(job.status),
        editHref: articleId
          ? `/admin/collections/article-family-content/${articleId}`
          : `/admin/collections/scheduled-publish-jobs/${job.id}`,
        ...(job.status === 'queued' &&
        articleId &&
        typeof revisionSequence === 'number' &&
        Number.isInteger(revisionSequence)
          ? { articleSchedule: { articleId, revisionSequence } }
          : {}),
      }
    })
  },
}

/** Coordinated content releases. */
export const contentReleasesProvider: CalendarSourceProvider = {
  id: 'content-releases',
  async list(payload, scope) {
    const releases = await findDocs(payload, {
      collection: 'content-releases',
      where: { site: { equals: scope.siteId } },
      depth: 0,
      limit: scope.limit ?? 200,
      sort: 'scheduledFor',
    })
    return releases.map((release) => projectRelease(release))
  },
}

/** The social distribution queue (RC3-16 scheduling). */
export const socialQueueProvider: CalendarSourceProvider = {
  id: 'social-queue',
  async list(payload, scope) {
    const queueItems = await findDocs(payload, {
      collection: 'social-queue-items',
      where: { 'account.site': { equals: scope.siteId } },
      depth: 1,
      limit: scope.limit ?? 200,
      sort: 'scheduledFor',
    })
    return queueItems.map((item): CalendarProjection => {
      const variant = item.variant as Doc | undefined
      const account = item.account as Doc | undefined
      const text = variant?.text ? String(variant.text) : ''
      return {
        id: `social-queue-item:${item.id}`,
        sourceType: 'social-queue-item',
        sourceId: String(item.id),
        siteId: scope.siteId,
        publicationId: null,
        spaceId: null,
        ownerId: account?.id ? String(account.id) : null,
        title: text ? `Social: ${text.slice(0, 80)}` : 'Social post',
        startsAt: item.scheduledFor ? String(item.scheduledFor) : null,
        timeZone: String(item.timeZone ?? 'UTC'),
        status: String(item.status),
        editHref: `/admin/collections/social-queue-items/${item.id}`,
      }
    })
  },
}

/** Scheduled newsletter sends. */
export const newsletterProvider: CalendarSourceProvider = {
  id: 'newsletters',
  async list(payload, scope) {
    const messages = await findDocs(payload, {
      collection: 'email-messages',
      where: {
        and: [{ site: { equals: scope.siteId } }, { scheduledFor: { exists: true } }],
      },
      depth: 0,
      limit: scope.limit ?? 200,
      sort: 'scheduledFor',
    })
    return messages.map(
      (message): CalendarProjection => ({
        id: `newsletter:${message.id}`,
        sourceType: 'newsletter',
        sourceId: String(message.id),
        siteId: scope.siteId,
        publicationId: message.publication ? id(message.publication) : null,
        spaceId: message.space ? id(message.space) : null,
        ownerId: null,
        title: String(message.subject ?? 'Newsletter'),
        startsAt: message.scheduledFor ? String(message.scheduledFor) : null,
        timeZone: 'UTC',
        status: String(message.status ?? 'draft'),
        editHref: `/admin/collections/email-messages/${message.id}`,
      }),
    )
  },
}

/** Live theater events (rooms with scheduled sessions). */
export const theaterEventsProvider: CalendarSourceProvider = {
  id: 'theater-events',
  async list(payload, scope) {
    return listTheaterCalendar(payload, [scope.siteId])
  },
}

/**
 * Standalone calendar entries — the manual/external entry store the
 * reschedule router already writes. This is the shape an imported
 * external event takes (an ICS import lands rows here, or registers
 * its own provider below); projecting the store means anything written
 * to it appears in the center with no further wiring.
 */
export const calendarEntriesProvider: CalendarSourceProvider = {
  id: 'calendar-entries',
  async list(payload, scope) {
    const entries = await findDocs(payload, {
      collection: 'calendar-entries',
      where: { site: { equals: scope.siteId } },
      depth: 0,
      limit: scope.limit ?? 200,
      sort: 'startsAt',
    })
    return entries.map(
      (entry): CalendarProjection => ({
        id: `calendar-entry:${entry.id}`,
        sourceType: 'calendar-entry',
        sourceId: String(entry.id),
        siteId: scope.siteId,
        publicationId: entry.publication ? id(entry.publication) : null,
        spaceId: entry.space ? id(entry.space) : null,
        ownerId: entry.owner ? id(entry.owner) : null,
        title: String(entry.title),
        startsAt: entry.startsAt ? String(entry.startsAt) : null,
        endsAt: entry.endsAt ? String(entry.endsAt) : null,
        timeZone: String(entry.timeZone ?? 'UTC'),
        status: String(entry.status),
        editHref: `/admin/collections/calendar-entries/${entry.id}`,
      }),
    )
  },
}

/**
 * Published events from the events module (RC4-06 WS-5) — the
 * `'event'` source type the calendar contracts always declared but no
 * provider ever emitted. Occurrences come from the events module's
 * own expansion (DST-correct recurrence, per-occurrence overrides),
 * never from a copied schedule.
 *
 * Privacy: a provider receives no member context, so it mirrors the
 * public ICS feed's rule exactly — only publicly discoverable events
 * (`canDiscoverPublic`) with NO `requiredEntitlement` policy are
 * projected. Entitlement-gated and non-public events never appear in
 * the unified calendar through this provider.
 */
export const eventsProvider: CalendarSourceProvider = {
  id: 'events',
  async list(payload, scope) {
    // Expansion is bounded to a 366-day window by the events
    // contracts; default to the year ahead when the caller gave no
    // window, and clamp an over-wide window to the bound.
    const from = scope.from ? new Date(scope.from) : new Date()
    let to = scope.to ? new Date(scope.to) : new Date(from.getTime() + 365 * 86_400_000)
    if (to.getTime() - from.getTime() > 366 * 86_400_000)
      to = new Date(from.getTime() + 366 * 86_400_000)
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to < from) return []
    // A fixed first page drops upcoming events on sites with a long archive.
    // Page by a unique key and keep old series: they can recur into this window.
    const visible: Doc[] = []
    for (let page = 1; ; page++) {
      const batch = await payload.find({
        collection: 'events',
        where: { site: { equals: scope.siteId } },
        depth: 0,
        page,
        limit: 250,
        sort: 'id',
        overrideAccess: true,
      } as never)
      visible.push(
        ...(batch.docs as unknown as Doc[]).filter(
          (record) => canDiscoverPublic(record) && !record.requiredEntitlement,
        ),
      )
      if (!batch.hasNextPage) break
    }
    const occurrences = publicEventOccurrences(
      visible.map(
        (record): EventRecord => ({
          ...record,
          id: String(record.id),
          site: scope.siteId,
          title: String(record.title),
          slug: String(record.slug),
          canonicalPath: String(record.canonicalPath),
          startsAt: String(record.startsAt),
          endsAt: typeof record.endsAt === 'string' ? record.endsAt : null,
          timeZone: String(record.timeZone ?? 'UTC'),
          status: String(record.status),
          visibility: record.visibility as EventRecord['visibility'],
          recurrence: record.recurrence as EventRecord['recurrence'],
          recurrenceOverrides: record.recurrenceOverrides as EventRecord['recurrenceOverrides'],
        }),
      ),
      from,
      to,
    )
    return occurrences.map(
      (occurrence): CalendarProjection => ({
        id: `event:${occurrence.id}:${occurrence.occurrenceStartsAt}`,
        sourceType: 'event',
        sourceId: occurrence.id,
        siteId: scope.siteId,
        publicationId: null,
        spaceId: null,
        ownerId: null,
        title: occurrence.title,
        startsAt: occurrence.occurrenceStartsAt,
        endsAt: occurrence.occurrenceEndsAt ?? null,
        timeZone: occurrence.timeZone,
        status: occurrence.status,
        editHref: `/admin/collections/events/${occurrence.id}`,
      }),
    )
  },
}

/**
 * The registered calendar sources, in readback order. External sources
 * (ICS subscriptions first, then Google Calendar, then Facebook
 * Events) append here as follow-on providers.
 */
export const calendarSourceProviders: CalendarSourceProvider[] = [
  theaterEventsProvider,
  scheduledContentProvider,
  contentReleasesProvider,
  socialQueueProvider,
  newsletterProvider,
  calendarEntriesProvider,
  eventsProvider,
]
