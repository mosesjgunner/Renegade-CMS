import type { Pool } from 'pg'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'

import {
  awardPoints,
  closePointsHold,
  reservePoints,
  reversePointsAward,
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

it('reverses only the source award, cancels affected holds, and does not create point debt', async () => {
  const wallet = { siteId: world.siteA.siteId, memberId: world.siteA.subscriber.memberId }
  const availableAt = new Date(Date.now() - 60_000)
  await awardPoints(pool, wallet, {
    sourceKey: 'source-a',
    units: 70,
    availableAt,
    expiresAt: new Date(Date.now() + 120_000),
  })
  await awardPoints(pool, wallet, { sourceKey: 'source-b', units: 30, availableAt })
  await expect(reservePoints(pool, wallet, { holdKey: 'original-cart', units: 75 })).resolves.toBe(
    'reserved',
  )
  const refund = { reversalKey: 'refund-a1', sourceKey: 'source-a', units: 30 }
  expect(
    await Promise.all([
      reversePointsAward(pool, wallet, refund),
      reversePointsAward(pool, wallet, refund),
    ]),
  ).toEqual([
    { applied: 30, shortfall: 0 },
    { applied: 30, shortfall: 0 },
  ])
  await expect(closePointsHold(pool, wallet, 'original-cart', 'settled')).resolves.toBe('released')
  await expect(reservePoints(pool, wallet, { holdKey: 'over-balance', units: 71 })).resolves.toBe(
    'insufficient',
  )
  await expect(reservePoints(pool, wallet, { holdKey: 'requote', units: 70 })).resolves.toBe(
    'reserved',
  )
  await expect(closePointsHold(pool, wallet, 'requote', 'settled')).resolves.toBe('settled')
  await expect(
    reversePointsAward(pool, wallet, {
      reversalKey: 'refund-a2',
      sourceKey: 'source-a',
      units: 31,
    }),
  ).resolves.toEqual({ applied: 0, shortfall: 31 })
  await expect(reversePointsAward(pool, wallet, { ...refund, units: 29 })).rejects.toThrow(
    'Conflicting',
  )
  await expect(
    reversePointsAward(pool, wallet, { ...refund, reversalKey: 'refund-a3', units: 10 }),
  ).rejects.toThrow('exceed')
  await expect(
    reversePointsAward(pool, wallet, { ...refund, sourceKey: 'source-b' }),
  ).rejects.toThrow('Conflicting')
  await expect(reservePoints(pool, wallet, { holdKey: 'no-debt', units: 1 })).resolves.toBe(
    'insufficient',
  )
  await awardPoints(pool, wallet, { sourceKey: 'source-c', units: 1, availableAt })
  await expect(reservePoints(pool, wallet, { holdKey: 'next-order', units: 1 })).resolves.toBe(
    'reserved',
  )
})

it('serializes settlement against source reversal', async () => {
  const wallet = { siteId: world.siteB.siteId, memberId: world.siteB.member.memberId }
  await awardPoints(pool, wallet, {
    sourceKey: 'award-race',
    units: 100,
    availableAt: new Date(Date.now() - 60_000),
  })
  await expect(reservePoints(pool, wallet, { holdKey: 'race-cart', units: 80 })).resolves.toBe(
    'reserved',
  )
  const [closed, reversed] = await Promise.all([
    closePointsHold(pool, wallet, 'race-cart', 'settled'),
    reversePointsAward(pool, wallet, {
      reversalKey: 'race-refund',
      sourceKey: 'award-race',
      units: 40,
    }),
  ])
  expect(['settled', 'released']).toContain(closed)
  if (closed === 'settled') {
    expect(reversed).toEqual({ applied: 20, shortfall: 20 })
    await expect(reservePoints(pool, wallet, { holdKey: 'balance-check', units: 1 })).resolves.toBe(
      'insufficient',
    )
  } else {
    expect(reversed).toEqual({ applied: 40, shortfall: 0 })
    await expect(
      reservePoints(pool, wallet, { holdKey: 'over-available', units: 61 }),
    ).resolves.toBe('insufficient')
    await expect(
      reservePoints(pool, wallet, { holdKey: 'balance-check', units: 60 }),
    ).resolves.toBe('reserved')
  }
})
