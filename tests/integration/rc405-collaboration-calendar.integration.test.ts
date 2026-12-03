/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { ensureRenegadePartyDemo, type DemoEnvironment } from '../helpers/renegadeparty-demo'
import { listUnifiedCalendar } from '../../src/modules/calendar/service'

/**
 * RC4-05 deciding check for ledger #24 (calendars): the unified
 * calendar is a cross-domain readback — one call returns entries
 * projected from the independent source providers (scheduled
 * content, releases, social queue, newsletters, events, manual
 * entries), scoped to the site, sorted by start. A foreign site's
 * scope must never see this site's entries.
 */
describe('RC4-05: unified calendar cross-domain readback (#24)', () => {
  let payload: Payload
  let demo: DemoEnvironment
  let siteId: string
  const suffix = randomUUID().slice(0, 8)

  beforeAll(async () => {
    payload = await getPayload({ config })
    demo = await ensureRenegadePartyDemo(payload)
    siteId = demo.siteId

    // One dated manual calendar entry so at least one provider has a
    // dated row for this site regardless of other suites' fixtures.
    await payload.create({
      collection: 'calendar-entries',
      data: {
        site: siteId,
        title: `RC4-05 calendar probe ${suffix}`,
        startsAt: new Date(Date.now() + 3_600_000).toISOString(),
        timeZone: 'America/Chicago',
        status: 'scheduled',
      },
      overrideAccess: true,
    } as never)
  }, 180_000)

  afterAll(async () => {
    await payload?.db?.destroy?.()
  })

  it('returns this site entries across providers, sorted by start time', async () => {
    const entries = await listUnifiedCalendar(payload, { siteId } as any)
    expect(Array.isArray(entries)).toBe(true)
    const mine = entries.filter((e) => e.title.includes(`RC4-05 calendar probe ${suffix}`))
    expect(mine).toHaveLength(1)
    expect(mine[0]?.sourceType).toBeTruthy()
    expect(mine[0]?.timeZone).toBe('America/Chicago')
    // Everything returned belongs to this site.
    expect(entries.every((e) => e.siteId === siteId)).toBe(true)
    // Dated entries are in ascending start order.
    const dated = entries.filter((e) => e.startsAt).map((e) => e.startsAt!)
    const sorted = [...dated].sort()
    expect(dated).toEqual(sorted)
  })

  it('a foreign site scope sees none of this site entries', async () => {
    const foreign = await listUnifiedCalendar(payload, {
      siteId: randomUUID(),
    } as any)
    expect(foreign.some((e) => e.title.includes(`RC4-05 calendar probe ${suffix}`))).toBe(false)
  })

  it('range filtering excludes entries outside the window', async () => {
    const past = await listUnifiedCalendar(payload, {
      siteId,
      from: new Date(Date.now() - 7 * 86_400_000).toISOString(),
      to: new Date(Date.now() - 3_600_000).toISOString(),
    } as any)
    expect(past.some((e) => e.title.includes(`RC4-05 calendar probe ${suffix}`))).toBe(false)
  })
})
