// RC4-14 performance bench harness.
//
// Measures the running server over HTTP and pairs every timing window
// with the database truth for the same window from pg_stat_statements:
// BOTH the SQL call count AND the rows returned (the owner's scorecard
// rule — a change that looks like a win while the database still ships
// 1,000 rows per visit is not a win).
//
// Modes:
//   routes — per route: reset pg stats, 1 cold hit + N warm hits,
//            snapshot the pg delta (calls, rows, top queries).
//   soak   — mixed workload: C workers cycle the route mix for D
//            seconds; totals, per-route status counts, latency
//            percentiles, pg delta, and server RSS samples.
//
// Usage:
//   BENCH_DATABASE_URL=postgresql://… \
//   node tests/rc4-14/bench.mjs routes <baseUrl> <session.json> <out.json> [warmSamples]
//   node tests/rc4-14/bench.mjs soak <baseUrl> <session.json> <out.json> [seconds] [workers] [serverPid]
//
// pg access shells out to psql (BENCH_PSQL, default: the local PG16
// client). pg_stat_statements must be loaded on the target database —
// a measurement-rig setting only; the product never depends on it.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'

const PSQL = process.env.BENCH_PSQL ?? '/usr/lib/postgresql/16/bin/psql'
const DB = process.env.BENCH_DATABASE_URL
if (!DB) throw new Error('BENCH_DATABASE_URL is required')

function psql(sql) {
  return execFileSync(PSQL, [DB, '-At', '-c', sql], { encoding: 'utf8' }).trim()
}

function pgReset() {
  psql('SELECT pg_stat_statements_reset()')
}

function pgSnapshot() {
  const totals = psql(
    "SELECT COALESCE(SUM(calls),0) || ',' || COALESCE(SUM(rows),0) FROM pg_stat_statements",
  )
  const [calls, rows] = totals.split(',').map(Number)
  const top = psql(
    `SELECT calls || '|' || rows || '|' || LEFT(query, 140) FROM pg_stat_statements ORDER BY calls DESC LIMIT 6`,
  )
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [c, r, ...rest] = line.split('|')
      return { calls: Number(c), rows: Number(r), query: rest.join('|') }
    })
  return { calls, rows, top }
}

function hit(base, route, headers) {
  return new Promise((resolve, reject) => {
    const url = new URL(route.path, base)
    const started = process.hrtime.bigint()
    const req = http.request(
      {
        host: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method: 'GET',
        headers: { ...(route.headers ?? {}), ...(headers ?? {}) },
      },
      (res) => {
        let bytes = 0
        res.on('data', (chunk) => (bytes += chunk.length))
        res.on('end', () => {
          const ms = Number(process.hrtime.bigint() - started) / 1e6
          resolve({ ms, status: res.statusCode, bytes })
        })
      },
    )
    req.on('error', reject)
    req.end()
  })
}

const round = (v) => Math.round(v * 10) / 10
function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  const pick = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
  return {
    n: samples.length,
    min: round(sorted[0]),
    p50: round(pick(0.5)),
    p95: round(pick(0.95)),
    max: round(sorted[sorted.length - 1]),
    mean: round(samples.reduce((a, b) => a + b, 0) / samples.length),
  }
}

function buildRoutes(session, origin) {
  const auth = { cookie: session.cookie, origin }
  return [
    { name: 'public-home', path: '/' },
    { name: 'public-articles', path: '/articles' },
    { name: 'public-article', path: session.articlePath },
    { name: 'public-events', path: '/events' },
    { name: 'public-store', path: '/store' },
    { name: 'admin-shell', path: '/admin' },
    { name: 'admin-api-schedule-health', path: '/api/admin/schedule-health', headers: auth },
    {
      name: 'rest-content-read',
      path: `/api/content/${session.articleId}?depth=2`,
      headers: auth,
    },
    {
      name: 'rest-social-queue-list',
      path: '/api/social-queue-items?limit=5&depth=0',
      headers: auth,
    },
  ]
}

async function runRoutes(base, session, warmSamples) {
  const origin = base
  const routes = buildRoutes(session, origin)
  const out = { mode: 'routes', base, warmSamples, routes: [] }
  for (const route of routes) {
    pgReset()
    const cold = await hit(base, route)
    const warm = []
    for (let i = 0; i < warmSamples; i++) warm.push(await hit(base, route))
    const pg = pgSnapshot()
    out.routes.push({
      name: route.name,
      path: route.path,
      cold: { ms: round(cold.ms), status: cold.status, bytes: cold.bytes },
      warm: {
        timing: stats(warm.map((w) => w.ms)),
        statuses: [...new Set(warm.map((w) => w.status))],
        bytes: warm[0]?.bytes ?? 0,
      },
      sql: { calls: pg.calls, rows: pg.rows, perRequest: round(pg.calls / (warmSamples + 1)) },
      topQueries: pg.top,
    })
    console.log(
      `${route.name}: cold=${round(cold.ms)}ms warm p50=${out.routes.at(-1).warm.timing.p50}ms ` +
        `sql calls=${pg.calls} rows=${pg.rows} (incl. cold)`,
    )
  }
  return out
}

async function runSoak(base, session, seconds, workers, serverPid) {
  const routes = buildRoutes(session, base)
  const deadline = Date.now() + seconds * 1000
  const perRoute = new Map(routes.map((r) => [r.name, { count: 0, errors: 0, times: [] }]))
  const rss = []
  const rssTimer = serverPid
    ? setInterval(() => {
        try {
          const out = execFileSync('ps', ['-o', 'rss=', '-p', String(serverPid)], {
            encoding: 'utf8',
          }).trim()
          if (out) rss.push(Math.round(Number(out) / 1024))
        } catch {
          /* process gone; samples stand */
        }
      }, 2000)
    : null
  pgReset()
  let total = 0
  async function worker() {
    let i = Math.floor(Math.random() * routes.length)
    while (Date.now() < deadline) {
      const route = routes[i++ % routes.length]
      const rec = perRoute.get(route.name)
      try {
        const r = await hit(base, route)
        rec.count++
        rec.times.push(r.ms)
        if (r.status >= 500) rec.errors++
        total++
      } catch {
        rec.count++
        rec.errors++
        total++
      }
    }
  }
  await Promise.all(Array.from({ length: workers }, worker))
  if (rssTimer) clearInterval(rssTimer)
  const pg = pgSnapshot()
  return {
    mode: 'soak',
    base,
    seconds,
    workers,
    totalRequests: total,
    requestsPerSecond: round(total / seconds),
    sql: { calls: pg.calls, rows: pg.rows },
    serverRssMb: rss.length
      ? { samples: rss.length, min: Math.min(...rss), max: Math.max(...rss), last: rss.at(-1) }
      : null,
    routes: [...perRoute.entries()].map(([name, rec]) => ({
      name,
      count: rec.count,
      errors: rec.errors,
      timing: rec.times.length ? stats(rec.times) : null,
    })),
  }
}

const [mode, base, sessionPath, outPath, arg1, arg2, arg3] = process.argv.slice(2)
const session = JSON.parse(readFileSync(sessionPath, 'utf8'))
let result
if (mode === 'routes') {
  result = await runRoutes(base, session, Number(arg1 ?? 10))
} else if (mode === 'soak') {
  result = await runSoak(
    base,
    session,
    Number(arg1 ?? 120),
    Number(arg2 ?? 4),
    arg3 ? Number(arg3) : null,
  )
} else {
  throw new Error(`unknown mode ${mode}`)
}
result.measuredAt = new Date().toISOString()
writeFileSync(outPath, JSON.stringify(result, null, 2))
console.log(`wrote ${outPath}`)
