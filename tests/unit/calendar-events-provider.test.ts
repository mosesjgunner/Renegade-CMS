import type { Payload } from 'payload'
import { expect, it, vi } from 'vitest'
import { eventsProvider } from '../../src/modules/calendar/providers'

it('shows upcoming events even when the site has over 1,000 older events', async () => {
  const siteId = 'site-calendar'
  const makeEvent = (id: string, startsAt: string) => ({
    id,
    site: siteId,
    title: id,
    slug: id,
    canonicalPath: `/events/${id}`,
    startsAt,
    timeZone: 'UTC',
    status: 'published',
    visibility: 'public',
  })
  const records = [
    ...Array.from({ length: 1_000 }, (_, index) =>
      makeEvent(`past-${index}`, '2026-12-01T15:00:00.000Z'),
    ),
    {
      ...makeEvent('past-series', '2026-12-31T15:00:00.000Z'),
      recurrence: { frequency: 'weekly', interval: 1, count: 2 },
    },
    makeEvent('upcoming', '2027-01-15T15:00:00.000Z'),
    {
      ...makeEvent('members-only', '2027-01-15T16:00:00.000Z'),
      requiredEntitlement: { resource: 'event:members-only', capability: 'attend' },
    },
  ]
  const find = vi.fn(async ({ page = 1, limit }: { page?: number; limit: number }) => ({
    docs: records.slice((page - 1) * limit, page * limit),
    hasNextPage: page * limit < records.length,
  }))
  const payload = { find } as unknown as Payload

  const entries = await eventsProvider.list(payload, {
    siteId,
    from: '2027-01-01T00:00:00.000Z',
    to: '2027-01-31T23:59:59.000Z',
  })

  expect(entries.map((entry) => entry.sourceId)).toEqual(['past-series', 'upcoming'])
  expect(find.mock.calls.length).toBeGreaterThan(1)
  for (const [options] of find.mock.calls)
    expect(options).toMatchObject({ where: { site: { equals: siteId } } })
})
