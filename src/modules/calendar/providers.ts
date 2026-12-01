/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Payload } from 'payload'
import type { CalendarProjection, CalendarScope } from './contracts'
import { listTheaterCalendar } from '../community/live-events'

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
      const content = (job.article as Doc | undefined)?.content as Doc | undefined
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
        editHref: `/admin/collections/scheduled-publish-jobs/${job.id}`,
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
]
