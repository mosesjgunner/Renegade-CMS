# HARD-11 — Scope

Pass: V1-HARD-11, infrastructure resilience and resource exhaustion
(adopted V1-HARD-01 plan §HARD-11). Base: fresh GitHub main `aa7161e`
(merge of #260). Control numbering continues HARD-10's register at
HC-95.

## What the plan asks for

Bound process/worker pools, DB connections, file descriptors,
subprocesses, network timeouts, temp files, upload sizes and queue
occupancy. Readiness dependency-aware; liveness never a destructive
recovery mechanism. Degraded modes that fail clearly and never
sacrifice authorization or durability. No restart storms, cascading
retries or sustained resource leaks. Recovery latency and
operator-visible signal monitored. Standard target 2 GB, 1 GB stress
only. The whole-appliance fault matrix (memory pressure, disk full,
network partition, provider slowdown…) is exercised **with PERF-12**
per the plan text; HARD-11 runs the drills this rig supports and files
the appliance matrix forward with that pairing intact.

Plus the item filed forward from HARD-10 (HC-85's forward filing):
ship the restart-on-unhealthy watcher — Compose restarts containers
whose process exits, but nothing restarts a container whose
healthcheck merely reports `unhealthy` (a hung worker with a stale
heartbeat stays down until an operator notices).

## Baseline findings (verified on the tree at `aa7161e`)

Already true, verified by inventory (see BASELINE.md): readiness is
dependency-aware and honest; liveness is dependency-free; every worker
healthchecks a heartbeat written only after a completed cycle; the
worker shuts down gracefully on SIGTERM with a bounded drain; jobs are
durable with stale-claim recovery; upload sizes are bounded end to
end by a validated config value; queue admission caps exist with loud
rejection; temp directories are created with mkdtemp and removed in
`finally`; worker knobs are range-validated at boot.

Gaps this pass closes:

1. **The database pool had no explicit bounds.** `payload.config`
   passed only `connectionString`, so library defaults ruled: pool max
   was implicit, and connection acquisition could wait **forever**
   (`connectionTimeoutMillis` defaults to 0) — a saturated or dead
   database hangs request/worker connection acquisition indefinitely
   instead of failing clearly. No statement timeout existed even as an
   option.
2. **No restart-on-unhealthy watcher shipped** (the HARD-10 filing).
3. **Queue occupancy had no operator-visible signal.** Admission caps
   bound growth, but `status:operational` reported nothing about queue
   depth, so a backlog building toward a cap was invisible until
   rejections started.

## In scope

- HC-95..HC-96: explicit, validated pool bounds wired into the
  Payload adapter; connection-budget arithmetic against stock
  PostgreSQL `max_connections` documented.
- HC-97..HC-99: readiness/liveness/heartbeat controls verified as
  built (no code change needed; evidence recorded).
- HC-100..HC-102: the watcher — dependency-aware restart-on-unhealthy
  with grace period, per-service restart budget, persisted state,
  operator-visible alarm on budget exhaustion, `--once`/`--dry-run`.
- HC-103: queue-depth probe in `status:operational` (pending per
  queue vs the admission caps, near-cap flag).
- HC-104..HC-107: upload bounds, temp-file discipline, graceful
  shutdown/durability, and degraded-mode clarity verified as built;
  the bounded acquisition timeout (HC-95) is the fix that makes
  DB-unavailable writes fail in bounded time.
- HC-108: capacity constraints documented in PRODUCTION_DEPLOYMENT
  (pool arithmetic, watcher behaviour and knobs, queue caps).
- HC-109: fault drills executed on this rig (watcher policy
  simulations, heartbeat staleness, pool acquisition timeout against
  a dead port).

## Out of scope / filed forward

- The whole-appliance fault matrix (memory pressure, CPU contention,
  disk full, slow filesystem, network partition, provider slowdown on
  a live appliance) — plan pairs it with **PERF-12**; the 72-hour soak
  is HARD-14/PERF-14. Filed forward, not silently dropped.
- The queue admission hook's framework seam (Payload 3.90.2
  `jobs.queue` bypasses collection hooks unless `runHooks`, which
  breaks the runner) — a HARD-07 filing that remains open against the
  framework; HARD-11 adds the visibility compensating control
  (HC-103) and does not re-litigate the seam.
- Owner decision register items (branch protection, Neo4j,
  standing-enforcement flip, federation labelling) — not build scope.
- Production build and browser journeys locally — CI arbitrates.
