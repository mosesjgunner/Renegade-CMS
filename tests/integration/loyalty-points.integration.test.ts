import type { Pool } from 'pg'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'

import {
  awardPoints,
  closePointsHold,
  reservePoints,
} from '../../src/modules/commerce/loyalty-points'
import config from '../../src/payload.config'
import { buildRc2World, teardownRc2World, type Rc2World } from '../fixtures/rc2-world'
import { ensureRenegadePartyDemo } from '../helpers/renegadeparty-demo'

let world: Rc2World
let payload: Payload
let pool: Pool

beforeAll(async () => {
  payload = await getPayload({ config })
  pool = (payload.db as typeof payload.db & { pool: Pool }).pool
  await ensureRenegadePartyDemo(payload)
  world = await buildRc2World(payload)
})

afterAll(async () => {
  try {
    if (world) await teardownRc2World(payload, world)
  } finally {
    await payload?.db?.destroy?.()
  }
})

it('allocates across lots without overspending, replays once and isolates sites', async () => {
  const wallet = { siteId: world.siteA.siteId, memberId: world.siteA.member.memberId }
  const wrong = { ...wallet, siteId: world.siteB.siteId }
  const availableAt = new Date(Date.now() - 60_000)
  const first = {
    sourceKey: 'order-early',
    units: 30,
    availableAt,
    expiresAt: new Date(Date.now() + 60_000),
  }
  await expect(awardPoints(pool, wallet, first)).resolves.toEqual({ created: true })
  await expect(awardPoints(pool, wallet, first)).resolves.toEqual({ created: false })
  await expect(awardPoints(pool, wallet, { ...first, units: 31 })).rejects.toThrow('Conflicting')
  await awardPoints(pool, wallet, { sourceKey: 'order-late', units: 70, availableAt })
  await expect(reservePoints(pool, wrong, { holdKey: 'wrong', units: 1 })).rejects.toThrow(
    'unavailable',
  )

  const requests = await Promise.all(
    Array.from({ length: 100 }, (_, i) =>
      reservePoints(pool, wallet, { holdKey: `cart-${i}`, units: 40 }),
    ),
  )
  const winners = requests.flatMap((state, i) => (state === 'reserved' ? [`cart-${i}`] : []))
  expect(winners).toHaveLength(2)
  const allocated = await pool.query<{ units: string; sources: string }>(
    `
    SELECT sum(units)::text AS units, count(DISTINCT source_key)::text AS sources
    FROM loyalty_point_allocations WHERE site_id=$1 AND member_id=$2
  `,
    [wallet.siteId, wallet.memberId],
  )
  expect(allocated.rows[0]).toEqual({ units: '80', sources: '2' })
  const [paid, canceled] = winners
  await expect(reservePoints(pool, wallet, { holdKey: paid, units: 41 })).rejects.toThrow(
    'Conflicting',
  )
  expect(
    await Promise.all([
      closePointsHold(pool, wallet, paid, 'settled'),
      closePointsHold(pool, wallet, paid, 'settled'),
    ]),
  ).toEqual(['settled', 'settled'])
  await expect(closePointsHold(pool, wallet, canceled, 'released')).resolves.toBe('released')
  await expect(closePointsHold(pool, wallet, canceled, 'settled')).resolves.toBe('released')
  await expect(reservePoints(pool, wallet, { holdKey: 'last-too-large', units: 61 })).resolves.toBe(
    'insufficient',
  )
  await expect(reservePoints(pool, wallet, { holdKey: 'last-exact', units: 60 })).resolves.toBe(
    'reserved',
  )
})
