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
 * Use the old paginated query as a positive control for the statement
 * probe and as the expected primary-site selection. Other suites leave
 * active sites behind, so neither expectation can assume an empty DB.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { resolveSiteSettings } from '../../src/modules/core/site-settings'
import { publicSiteForHost } from '../../src/modules/public/site-scope'

let payload: Payload
const fixtureIds: string[] = []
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

async function measure<T>(operation: () => Promise<T>) {
  probe.totalStatements = 0
  probe.sitesCountStatements = 0
  probe.counting = true
  try {
    const result = await operation()
    return { result, total: probe.totalStatements, siteCounts: probe.sitesCountStatements }
  } finally {
    probe.counting = false
  }
}

describe('PERF-04: publicSiteForHost issues no count(*) against sites', () => {
  beforeAll(async () => {
    payload = await getPayload({ config })
    vi.stubEnv('LOCAL_E2E_TEST_MODE', undefined)
    for (const index of [1, 2]) {
      const suffix = randomUUID().slice(0, 8)
      const site = await payload.create({
        collection: 'sites',
        data: {
          name: `PERF-04 Probe ${index} ${suffix}`,
          slug: `perf04-probe-${index}-${suffix}`,
          lifecycle: 'active',
          communityRegistrationPolicy: 'open',
          commentReactionCodes: ['thumbs_up', 'heart', 'insightful', 'applause'],
        },
        overrideAccess: true,
      })
      fixtureIds.push(site.id)
    }
    installStatementProbe()
  })

  afterAll(async () => {
    restorePool?.()
    vi.unstubAllEnvs()
    for (const id of fixtureIds) {
      // Site creation also creates a default publication. Remove only our fixtures.
      await payload.delete({
        collection: 'publications',
        where: { site: { equals: id } },
        overrideAccess: true,
      })
      await payload.delete({ collection: 'sites', id, overrideAccess: true })
    }
  })

  it('preserves the multi-site local fallback while eliminating sites count statements', async () => {
    const { canonicalOriginsBySite } = await resolveSiteSettings(payload, { includeTheme: false })
    const mappedHosts = new Set(
      Object.values(canonicalOriginsBySite).flatMap((origin) => {
        try {
          return [new URL(origin).hostname.toLowerCase()]
        } catch {
          return []
        }
      }),
    )
    const host = ['localhost', '127.0.0.1', '[::1]'].find(
      (candidate) => !mappedHosts.has(candidate),
    )
    if (!host) throw new Error('No unmapped loopback host available for the fallback probe')

    // Old multi-site fallback: one default page of active sites, in its
    // existing order. Query live data so this holds in the whole suite.
    const control = await measure(() =>
      payload.find({
        collection: 'sites',
        where: { lifecycle: { equals: 'active' } },
        depth: 0,
        overrideAccess: true,
      }),
    )
    expect(control.result.docs.length).toBeGreaterThan(1)
    expect(control.siteCounts).toBeGreaterThan(0)
    const expected =
      control.result.docs.find((site) => !canonicalOriginsBySite[site.id]) ?? control.result.docs[0]

    const actual = await measure(() => publicSiteForHost(payload, host))
    expect(actual.total).toBeGreaterThan(0)
    expect(actual.result).toBe(String(expected.id))
    expect(actual.siteCounts).toBe(0)
  })
})
