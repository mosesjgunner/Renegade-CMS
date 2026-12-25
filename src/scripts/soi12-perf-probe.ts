/**
 * SOI-12 — performance probe (charter §8 SOI-12; gate A41).
 *
 * Measures the social operations read surfaces at the charter's
 * reference workload on WHATEVER rig runs it, and says so: the
 * charter's reference rig is a 4 GB / 2 vCPU small VPS; this
 * probe records the actual machine (CPU count, total RAM, Node
 * version) beside every number, and the release report quotes
 * the rig with the results. A number without its rig is not
 * evidence.
 *
 * Workload (seeded by SQL into a dedicated *_release_acceptance
 * database, then removed again): 10 connected accounts, 500
 * conversations, 10,000 retained interaction items, 50,000
 * listening observations, 2 operators' scope. Surfaces measured
 * server-side, warm, 30 iterations each after 3 warm-ups:
 *   - inbox list (listInboxConversations, page of 50) — the
 *     charter's provisional p95 target surface (<= 500 ms);
 *   - inbox read (getInboxConversation, one thread);
 *   - workspace overview (loadWorkspaceOverview);
 *   - streams list (listListeningObservations, page of 50).
 *
 * Run:  npx tsx src/scripts/soi12-perf-probe.ts [out.json]
 * Requires DATABASE_URL + PAYLOAD_SECRET like every acceptance
 * script. Refuses any database not ending in _release_acceptance.
 */
import { writeFileSync } from 'node:fs'
import { cpus, totalmem } from 'node:os'
import process from 'node:process'

import { getPayload, type Payload } from 'payload'

import config from '../payload.config'
import { getInboxConversation, listInboxConversations } from '../modules/social/inbox'
import { listListeningObservations } from '../modules/social/listening'
import { loadWorkspaceOverview } from '../modules/social/release'

const ITERATIONS = 30
const WARMUPS = 3

const percentile = (values: number[], p: number): number => {
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  return Math.round((sorted[Math.max(0, index)] ?? 0) * 10) / 10
}

const measure = async (
  label: string,
  fn: () => Promise<unknown>,
): Promise<{ label: string; p50Ms: number; p95Ms: number; maxMs: number; runs: number }> => {
  for (let i = 0; i < WARMUPS; i++) await fn()
  const times: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const start = performance.now()
    await fn()
    times.push(performance.now() - start)
  }
  return {
    label,
    p50Ms: percentile(times, 50),
    p95Ms: percentile(times, 95),
    maxMs: Math.round(Math.max(...times) * 10) / 10,
    runs: times.length,
  }
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL ?? ''
  if (
    !/_release_acceptance(\?|$)/.test(databaseUrl) &&
    !databaseUrl.includes('_release_acceptance')
  )
    throw new Error('SOI-12 perf probe requires a dedicated *_release_acceptance database.')

  const payload: Payload = await getPayload({ config })
  const pool = (payload.db as any).pool
  const nonce = Math.random().toString(36).slice(2, 8)

  const site: any = await payload.create({
    collection: 'sites',
    data: {
      name: `SOI-12 perf probe ${nonce}`,
      slug: `soi12-perf-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  })
  const siteId = String(site.id)
  const scope = { actorId: 'perf-probe', isGlobalOwner: true, authorizedSiteIds: [siteId] }

  try {
    const accountIds: string[] = []
    for (let i = 0; i < 10; i++) {
      const account: any = await payload.create({
        collection: 'social-accounts',
        data: {
          site: siteId,
          displayName: `Probe account ${i}`,
          network: 'bluesky',
          actorType: 'site',
          externalAccountId: `perf-${nonce}-${i}`,
          capabilityState: 'available',
          capabilities: {},
          credentialHealth: 'healthy',
        } as never,
        overrideAccess: true,
      })
      accountIds.push(String(account.id))
    }
    const stream: any = await payload.create({
      collection: 'social-listening-streams' as never,
      data: {
        site: siteId,
        label: `Probe stream ${nonce}`,
        network: 'bluesky',
        kind: 'owned-mentions',
        account: accountIds[0],
        query: {},
        sourceConfig: {},
        status: 'active',
        cadenceMinutes: 60,
        lastStatus: 'never',
        alertConfig: { dailyCap: 5 },
        retentionCategory: 'interaction',
      } as never,
      overrideAccess: true,
    })
    const streamId = String(stream.id)

    // Volume fixtures by SQL (harness seeding only — the rows are
    // shaped exactly like the runtime's own projections).
    await pool.query(
      `INSERT INTO social_conversations
         (id, site_id, account_id, canonical_key, channel_type, thread_remote_id, status, priority, retention_category, updated_at, created_at)
       SELECT gen_random_uuid(), $1, $2::uuid, 'perf-' || g, 'public-comment', 'thread-' || g,
              (ARRAY['new','open','pending','resolved'])[1 + (g % 4)]::"public"."enum_social_conversations_status",
              'normal'::"public"."enum_social_conversations_priority", 'interaction', now(), now() - (g || ' minutes')::interval
       FROM generate_series(1, 500) AS g`,
      [siteId, accountIds[0]],
    )
    const conversationIds: Array<{ id: string }> = (
      await pool.query(`SELECT id FROM social_conversations WHERE site_id = $1`, [siteId])
    ).rows
    await pool.query(
      `INSERT INTO social_interaction_items
         (id, site_id, account_id, conversation_id, canonical_key, direction, remote_id, body, remote_at, retention_category, updated_at, created_at)
       SELECT gen_random_uuid(), $1, $2::uuid, ($3::jsonb ->> (g % 500))::uuid, 'perf-item-' || g,
              (CASE WHEN g % 2 = 0 THEN 'inbound' ELSE 'outbound' END)::"public"."enum_social_interaction_items_direction", 'remote-' || g,
              'Probe interaction body ' || g, now() - (g || ' minutes')::interval, 'interaction', now(), now()
       FROM generate_series(1, 10000) AS g`,
      [siteId, accountIds[0], JSON.stringify(conversationIds.map((row) => row.id))],
    )
    await pool.query(
      `INSERT INTO social_listening_observations
         (id, site_id, stream_id, account_id, dedupe_key, network, source_kind, remote_id, body, remote_at, retention_category, updated_at, created_at)
       SELECT gen_random_uuid(), $1, $2::uuid, $3::uuid, 'perf-obs-' || g, 'bluesky', 'owned-mentions',
              'obs-' || g, 'Probe observation ' || g, now() - (g || ' minutes')::interval, 'interaction', now(), now()
       FROM generate_series(1, 50000) AS g`,
      [siteId, streamId, accountIds[0]],
    )

    const counts = {
      accounts: accountIds.length,
      conversations: conversationIds.length,
      interactionItems: 10_000,
      observations: 50_000,
    }

    const results = []
    results.push(
      await measure('inbox list (page 50)', () =>
        listInboxConversations(payload, scope, { siteId }, { limit: 50 }),
      ),
    )
    const firstConversation = conversationIds[0]?.id ?? ''
    results.push(
      await measure('inbox read (one thread)', () =>
        getInboxConversation(payload, scope, firstConversation),
      ),
    )
    results.push(
      await measure('workspace overview', () => loadWorkspaceOverview(payload, scope, siteId)),
    )
    results.push(
      await measure('streams observations list (page 50)', () =>
        listListeningObservations(payload, scope, { streamId, limit: 50 }),
      ),
    )

    const report = {
      probe: 'SOI-12 A41',
      measuredAt: new Date().toISOString(),
      rig: {
        cpus: cpus().length,
        cpuModel: cpus()[0]?.model ?? 'unknown',
        totalMemoryGiB: Math.round((totalmem() / 1024 ** 3) * 10) / 10,
        node: process.version,
        note: 'The charter reference rig is a 4 GB / 2 vCPU small VPS. These numbers were measured on the rig described here, NOT on that reference rig, unless they happen to match.',
      },
      workload: counts,
      provisionalTarget: 'p95 inbox list/read <= 500 ms server-side under warm local test',
      results,
    }
    console.log(JSON.stringify(report, null, 2))
    const out = process.argv[2]
    if (out) writeFileSync(out, JSON.stringify(report, null, 2))
  } catch (error) {
    console.error('SOI-12 perf probe failed before completing:', error)
    throw error
  } finally {
    // Remove every probe row again; the acceptance DB is shared
    // with the integration suites. Each delete is independent:
    // a cleanup failure must never mask the measurement result.
    // (publications.site_id is NOT NULL with a SET NULL foreign
    // key, so the site's publication rows go before the site.)
    const cleanup: Array<[string, string]> = [
      [`DELETE FROM social_listening_observations WHERE site_id = $1`, siteId],
      [`DELETE FROM social_interaction_items WHERE site_id = $1`, siteId],
      [`DELETE FROM social_conversations WHERE site_id = $1`, siteId],
      [`DELETE FROM social_listening_streams WHERE site_id = $1`, siteId],
      [`DELETE FROM social_release_settings WHERE site_id = $1`, siteId],
      [`DELETE FROM social_accounts WHERE site_id = $1`, siteId],
      [`DELETE FROM publications WHERE site_id = $1`, siteId],
      [`DELETE FROM sites WHERE id = $1`, siteId],
    ]
    for (const [sql, param] of cleanup) {
      try {
        await pool.query(sql, [param])
      } catch (error) {
        console.error(`cleanup step failed (${sql}):`, error)
      }
    }
    await payload.db.destroy?.()
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
