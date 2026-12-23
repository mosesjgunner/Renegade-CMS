import { afterAll, beforeAll, expect, it } from 'vitest'
import { Client } from 'pg'
import { getPayload, type Payload } from 'payload'

let payload: Payload
const previousMax = process.env.DATABASE_POOL_MAX
const previousTimeout = process.env.DATABASE_POOL_CONNECTION_TIMEOUT_MS

beforeAll(async () => {
  // The release runner uses a disposable, migrated acceptance database.
  // Load the actual application's configuration with its minimum supported
  // pool size. Do not change other tests' independently created adapters.
  process.env.DATABASE_POOL_MAX = '1'
  process.env.DATABASE_POOL_CONNECTION_TIMEOUT_MS = '2000'
  const { default: config } = await import('../../src/payload.config')
  payload = await getPayload({ config, key: 'postgres-pool-startup-proof' })
})

afterAll(async () => {
  await payload?.db.destroy?.()
  if (previousMax === undefined) delete process.env.DATABASE_POOL_MAX
  else process.env.DATABASE_POOL_MAX = previousMax
  if (previousTimeout === undefined) delete process.env.DATABASE_POOL_CONNECTION_TIMEOUT_MS
  else process.env.DATABASE_POOL_CONNECTION_TIMEOUT_MS = previousTimeout
})

it('reuses the single startup connection and recovers from an idle backend disconnect', async () => {
  const pool = payload.db.pool
  const first = await pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
  expect(pool.totalCount).toBe(1)
  expect(pool.idleCount).toBe(1)
  const sites = await payload.find({
    collection: 'sites',
    depth: 0,
    limit: 1,
    overrideAccess: true,
  })
  expect(sites.totalDocs).toBeGreaterThan(0)

  // Terminate just the disposable test pool's idle connection, using a
  // separate test client. The pg pool should remove that client and create
  // a new one on demand, without leaking the sole configured pool slot.
  const connectionString = process.env.DATABASE_URL
  if (!connectionString || !new URL(connectionString).pathname.endsWith('_release_acceptance'))
    throw new Error('This test requires a disposable release acceptance database.')
  const admin = new Client({ connectionString })
  await admin.connect()
  try {
    const pid = first.rows[0].pid
    const disconnected = new Promise<void>((resolve) => {
      pool.once('error', () => resolve())
    })
    const result = await admin.query<{ stopped: boolean }>(
      'SELECT pg_terminate_backend($1) AS stopped',
      [pid],
    )
    expect(result.rows[0].stopped).toBe(true)
    await disconnected
    const second = await pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
    expect(second.rows[0].pid).not.toBe(pid)
    expect(pool.totalCount).toBe(1)
    expect(pool.idleCount).toBe(1)
    expect(
      (await payload.find({ collection: 'sites', depth: 0, limit: 1, overrideAccess: true }))
        .totalDocs,
    ).toBe(sites.totalDocs)
  } finally {
    await admin.end()
  }
})
