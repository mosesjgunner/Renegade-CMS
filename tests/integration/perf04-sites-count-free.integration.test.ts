/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * V1-PERF-04 proof: the `sites` finds in `publicSiteForHost` must not pay
 * the totalDocs count query (`select count(*) from "sites" ...`, measured
 * at 19/req in the PERF-00 schedule-health window) whose result is never
 * read.
 *
 * Method (the in-process statement-counting probe style of RC2-H-07,
 * which bisected the schedule-health flood with statement counting
 * rather than wall-clock timing): wrap the pg Pool's `connect` so every
 * client it hands out records the SQL text of the statements it runs,
 * then count `count(...)` statements against the sites table issued
 * during one `publicSiteForHost` execution that is known to reach the
 * fallback `sites` find (no canonicalOriginsBySite match, local host).
 *
 * pg_stat_statements is not used: it is not in
 * shared_preload_libraries on this cluster (verified 2026-12-09), so it
 * records nothing.
 *
 * Expected: on the pre-conversion code this test FAILS with
 * sitesCountStatements >= 1; after the conversion it passes with 0,
 * while the resolved site id is unchanged.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { publicSiteForHost } from '../../src/modules/public/site-scope'

let payload: Payload
let siteId = ''
let restorePool: (() => void) | null = null
const probe = { counting: false, sitesCountStatements: 0, totalStatements: 0 }

function installStatementProbe() {
  const adapter = (payload as any).db
  const pool = adapter.pool
  const originalConnect = pool.connect.bind(pool)
  const patchClient = (client: any) => {
    if (!client || client.__perf04Probed) return
    const originalQuery = client.query.bind(client)
    client.query = (...queryArgs: any[]) => {
      if (probe.counting) {
        const first = queryArgs[0]
        const text =
          typeof first === 'string' ? first : typeof first?.text === 'string' ? first.text : ''
        probe.totalStatements += 1
        if (/count\s*\(/i.test(text) && /"?sites"?/.test(text)) {
          probe.sitesCountStatements += 1
        }
      }
      return originalQuery(...queryArgs)
    }
    client.__perf04Probed = true
  }
  pool.connect = (...args: any[]) => {
    // pg supports both promise and callback styles; Payload's own
    // connect-with-reconnect helper uses the callback form, whose
    // return value is undefined — handle both without breaking either.
    const callback = args[args.length - 1]
    if (typeof callback === 'function') {
      return originalConnect(...args.slice(0, -1), (err: any, client: any, done: any) => {
        patchClient(client)
        callback(err, client, done)
      })
    }
    return originalConnect(...args).then((client: any) => {
      patchClient(client)
      return client
    })
  }
  restorePool = () => {
    pool.connect = originalConnect
  }
}

describe('PERF-04: publicSiteForHost issues no count(*) against sites', () => {
  beforeAll(async () => {
    payload = await getPayload({ config })
    const suffix = randomUUID().slice(0, 8)
    const site = await payload.create({
      collection: 'sites',
      data: {
        name: `PERF-04 Probe ${suffix}`,
        slug: `perf04-probe-${suffix}`,
        lifecycle: 'active',
      },
      overrideAccess: true,
    } as never)
    siteId = String((site as any).id)
    installStatementProbe()
  })

  afterAll(() => {
    restorePool?.()
  })

  it('fallback find resolves the single active site with zero sites count statements', async () => {
    // Warm-up on a distinct host (React cache() keys on the host, so the
    // measured call below cannot reuse a memoized result): pool clients
    // get patched and one-off connection work happens here, uncounted.
    await publicSiteForHost(payload, 'localhost:3104')

    probe.sitesCountStatements = 0
    probe.totalStatements = 0
    probe.counting = true
    let resolved = ''
    try {
      resolved = await publicSiteForHost(payload, 'localhost:4104')
    } finally {
      probe.counting = false
    }
    console.log(
      `PERF-04 probe: totalStatements=${probe.totalStatements} sitesCountStatements=${probe.sitesCountStatements} resolved=${resolved}`,
    )
    expect(probe.totalStatements).toBeGreaterThan(0)
    expect(resolved).toBe(siteId)
    expect(probe.sitesCountStatements).toBe(0)
  })
})
