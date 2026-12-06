import { createHmac } from 'node:crypto'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { parseClaimFragment } from '../../src/modules/operations/claim-handoff'
import { ensureBootstrap } from '../../src/modules/operations/installation'
import { loadConfig, type AppConfig } from '../../src/modules/core/config'

const testConfig: AppConfig = {
  ...loadConfig(),
  appUrl: 'https://cms.example.test',
  payloadSecret: '01234567890123456789012345678901',
}

type Row = {
  state: 'incomplete' | 'installing' | 'complete'
  bootstrap_token_hash: string | null
  bootstrap_expires_at: Date | null
  registration_challenge: string | null
  registration_email: string | null
  registration_session_hash: string | null
}

function hashValue(value: string, secret: string): string {
  return createHmac('sha256', secret).update(value).digest('hex')
}

/** In-memory singleton installation_state row behind the pool surface installation.ts uses. */
function fakePayload(initial: Row | null, options: { failInsert?: boolean } = {}) {
  let row = initial
  const inserts: unknown[][] = []
  const pool = {
    query: async (text: string, values?: readonly unknown[]) => {
      if (text.includes('INSERT INTO installation_state')) {
        inserts.push([...(values ?? [])])
        if (options.failInsert) throw new Error('duplicate singleton')
        row = {
          state: 'incomplete',
          bootstrap_token_hash: values?.[0] as string,
          bootstrap_expires_at: values?.[1] as Date,
          registration_challenge: null,
          registration_email: null,
          registration_session_hash: null,
        }
        return { rowCount: 1, rows: [] }
      }
      if (text.includes('FROM installation_state')) {
        return { rowCount: row ? 1 : 0, rows: row ? [row] : [] }
      }
      return { rowCount: 0, rows: [] }
    },
  }
  return { payload: { config: { secret: testConfig.payloadSecret }, db: { pool } }, inserts }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ensureBootstrap minting seam (installer claim handoff)', () => {
  it('mints on a fresh install and returns the real claim URL for the stored token', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { payload, inserts } = fakePayload(null)

    const status = await ensureBootstrap(payload as never, testConfig)

    expect(status.state).toBe('incomplete')
    expect(inserts).toHaveLength(1)
    expect(status.claimUrl).toBeDefined()
    const token = parseClaimFragment(new URL(status.claimUrl!).hash)
    expect(token).not.toBeNull()
    // The printed link carries exactly the token whose HMAC hash was stored:
    // single-use claim machinery is unchanged, the link is real.
    expect(inserts[0][0]).toBe(hashValue(token!, testConfig.payloadSecret))
    expect(status.claimUrl).toBe(`https://cms.example.test/setup#claim=${token}`)
  })

  it('does not mint a second token when a bootstrap row already exists', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const existing: Row = {
      state: 'incomplete',
      bootstrap_token_hash: 'existing-hash',
      bootstrap_expires_at: new Date(Date.now() + 10 * 60 * 1000),
      registration_challenge: null,
      registration_email: null,
      registration_session_hash: null,
    }
    const { payload, inserts } = fakePayload(existing)

    const status = await ensureBootstrap(payload as never, testConfig)

    expect(status.state).toBe('incomplete')
    // The raw token of an already-minted bootstrap is unrecoverable (only
    // its hash is stored), so no claim URL is fabricated.
    expect(status.claimUrl).toBeUndefined()
    expect(inserts).toHaveLength(0)
  })

  it('returns no claim URL when another process wins the singleton insert race', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const winner: Row = {
      state: 'incomplete',
      bootstrap_token_hash: 'winner-hash',
      bootstrap_expires_at: new Date(Date.now() + 10 * 60 * 1000),
      registration_challenge: null,
      registration_email: null,
      registration_session_hash: null,
    }
    // First read: no row. Insert: throws (winner landed). Second read: winner's row.
    let reads = 0
    const pool = {
      query: async (text: string) => {
        if (text.includes('INSERT INTO installation_state')) throw new Error('duplicate singleton')
        if (text.includes('FROM installation_state')) {
          reads += 1
          return reads === 1 ? { rows: [] } : { rows: [winner] }
        }
        return { rows: [] }
      },
    }
    const payload = { config: { secret: testConfig.payloadSecret }, db: { pool } }

    const status = await ensureBootstrap(payload as never, testConfig)

    expect(status.state).toBe('incomplete')
    expect(status.claimUrl).toBeUndefined()
  })

  it('never returns a claim URL for a completed installation', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const complete: Row = {
      state: 'complete',
      bootstrap_token_hash: null,
      bootstrap_expires_at: null,
      registration_challenge: null,
      registration_email: null,
      registration_session_hash: null,
    }
    const { payload, inserts } = fakePayload(complete)

    const status = await ensureBootstrap(payload as never, testConfig)

    expect(status.state).toBe('complete')
    expect(status.claimUrl).toBeUndefined()
    expect(inserts).toHaveLength(0)
  })
})
