import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '@/app/(frontend)/health/ready/route'
import { migrations } from '@/migrations'

const mockFind = vi.fn()
const mockQuery = vi.fn()
let mockPool: unknown

vi.mock('@payload-config', () => ({
  default: {},
}))

vi.mock('payload', () => ({
  getPayload: vi.fn(async () => ({
    find: mockFind,
    db: {
      pool: mockPool,
    },
  })),
}))

const appliedNameRows = (names: readonly string[]) => ({
  rows: names.map((name) => ({ name })),
})

const schemaRows = {
  rows: [
    { table_name: 'events', column_name: 'required_entitlement' },
    { table_name: 'scheduled_publish_jobs', column_name: 'lease_owner' },
  ],
}

describe('GET /health/ready probe integrity', () => {
  beforeEach(() => {
    mockFind.mockReset()
    mockQuery.mockReset()
    mockPool = { query: mockQuery }
  })

  it('returns 200 ready when migrations and schema columns are all valid', async () => {
    mockFind.mockResolvedValueOnce([{ id: 'site-1' }])
    mockQuery
      .mockResolvedValueOnce(appliedNameRows(migrations.map((migration) => migration.name)))
      .mockResolvedValueOnce(schemaRows) // schema columns check

    const res = await GET()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({
      status: 'ready',
      checks: { database: 'ok', migrations: 'applied' },
    })
  })

  it('returns 503 not_ready when migrations are pending', async () => {
    mockFind.mockResolvedValueOnce([{ id: 'site-1' }])
    mockQuery.mockResolvedValueOnce(
      appliedNameRows(migrations.slice(0, 10).map((migration) => migration.name)),
    ) // only some of the expected names applied

    const res = await GET()
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body).toEqual({
      status: 'not_ready',
      checks: { database: 'ok', migrations: 'pending' },
    })
  })

  it('returns 503 not_ready when the applied count matches but the names differ', async () => {
    mockFind.mockResolvedValueOnce([{ id: 'site-1' }])
    // Same COUNT as the expected list, but one expected name is replaced by
    // an unknown one: a count-only check would wrongly pass this.
    const names = migrations.map((migration) => migration.name)
    names[names.length - 1] = '99999999_999999_not_a_real_migration'
    mockQuery.mockResolvedValueOnce(appliedNameRows(names))

    const res = await GET()
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body).toEqual({
      status: 'not_ready',
      checks: { database: 'ok', migrations: 'pending' },
    })
  })

  it('returns 503 not_ready with checks unavailable when the pool is absent', async () => {
    mockPool = undefined
    mockFind.mockResolvedValueOnce([{ id: 'site-1' }])

    const res = await GET()
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body).toEqual({
      status: 'not_ready',
      checks: { database: 'ok', migrations: 'unavailable', schema: 'unavailable' },
    })
    expect(mockQuery).not.toHaveBeenCalled()
  })

  it('returns 503 not_ready when critical runtime columns are missing in schema', async () => {
    mockFind.mockResolvedValueOnce([{ id: 'site-1' }])
    mockQuery
      .mockResolvedValueOnce(appliedNameRows(migrations.map((migration) => migration.name)))
      .mockResolvedValueOnce({
        rows: [{ table_name: 'events', column_name: 'required_entitlement' }], // only 1 column found, scheduled_publish_jobs.lease_owner missing!
      })

    const res = await GET()
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body).toEqual({
      status: 'not_ready',
      checks: { database: 'ok', schema: 'corrupted' },
    })
  })

  it('returns 503 not_ready when database is unavailable', async () => {
    mockFind.mockRejectedValueOnce(new Error('Connection terminated unexpectedly'))

    const res = await GET()
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body).toEqual({
      status: 'not_ready',
      checks: { database: 'unavailable' },
    })
  })
})
