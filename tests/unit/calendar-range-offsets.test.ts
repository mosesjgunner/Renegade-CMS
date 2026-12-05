import type { Payload } from 'payload'
import { expect, it, vi } from 'vitest'
import type { CalendarProjection } from '../../src/modules/calendar/contracts'
import { listUnifiedCalendar } from '../../src/modules/calendar/service'

const { list } = vi.hoisted(() => ({ list: vi.fn() }))
vi.mock('../../src/modules/calendar/providers', () => ({
  calendarSourceProviders: [{ id: 'fixture', list }],
}))

const entry = (id: string, startsAt: string | null): CalendarProjection => ({
  id,
  sourceType: 'calendar-entry',
  sourceId: id,
  siteId: 'site',
  title: id,
  startsAt,
  timeZone: 'UTC',
  status: 'scheduled',
  editHref: '/calendar',
})

it('filters inclusive bounds with a timezone offset by instant, not text', async () => {
  list.mockResolvedValue([
    entry('too-early', '2026-12-06T00:59:59.000Z'),
    entry('at-start', '2026-12-06T01:00:00.000Z'),
    entry('at-end', '2026-12-06T02:00:00.000Z'),
    entry('too-late', '2026-12-06T02:00:01.000Z'),
    entry('unscheduled', null),
  ])
  const entries = await listUnifiedCalendar({} as Payload, {
    siteId: 'site',
    from: '2026-12-05T19:00:00-06:00',
    to: '2026-12-05T20:00:00-06:00',
  })
  expect(entries.map(({ id }) => id)).toEqual(['at-start', 'at-end'])
})

it('sorts equivalent date formats by actual time and leaves unscheduled entries last', async () => {
  list.mockResolvedValue([
    entry('later', '2026-12-05T21:00:00-06:00'),
    entry('earlier', '2026-12-06T02:00:00.000Z'),
    entry('unscheduled', null),
  ])
  const entries = await listUnifiedCalendar({} as Payload, { siteId: 'site' })
  expect(entries.map(({ id }) => id)).toEqual(['earlier', 'later', 'unscheduled'])
})
