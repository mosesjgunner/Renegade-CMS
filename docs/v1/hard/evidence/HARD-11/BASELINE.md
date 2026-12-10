# HARD-11 — Baseline (tree at `aa7161e`, before this pass)

Verified by direct inventory of the tree; each item names its source.

## Already true (verified, no build needed)

- **Readiness is dependency-aware and honest.**
  `src/app/(frontend)/health/ready/route.ts` verifies a real site
  query, the migration ledger as a SET of applied names (not a
  count), and critical runtime columns. If the raw pool is
  unavailable the checks report `unavailable` and return 503 —
  unverifiable is never reported as verified. Failures are
  non-disclosing in the body and detailed in server logs.
- **Liveness is dependency-free.** `health/live/route.ts` is a pure
  function returning `{ status: 'live' }`; it touches no database or
  provider, so liveness can never be a destructive signal.
- **Worker health is a real heartbeat.** Every worker service in
  `compose.production.yaml` (worker, account-mail, media,
  media-heavy) healthchecks `docker/worker-healthcheck.mjs` against a
  heartbeat file (45 s max age, `WORKER_HEARTBEAT_MAX_AGE_MS`) that
  `src/scripts/run-jobs-worker.ts` writes only after a full cycle
  completes. A hung worker goes stale-heartbeat → unhealthy.
- **Graceful shutdown.** The worker handles SIGTERM/SIGINT by
  stopping intake, draining the in-flight cycle behind a 25 s
  deadline, and destroying Payload before exit. Jobs are durable
  PostgreSQL rows; claimed work from a killed worker is reclaimed by
  the stale-claim sweeps (15 min default) in the next cycles
  (HARD-07).
- **Upload sizes are bounded end to end.** `MEDIA_MAX_UPLOAD_BYTES`
  (default 25 MB, validated 1..100 MB in core config) is enforced by
  a bounded body read at `api/media/upload/route.ts`, a declared-size
  pre-check at `api/media/[id]/route.ts`, and checks in the media
  workflow, capture service, studio upload and submissions paths.
- **Queue occupancy is capped with loud rejection.**
  `src/modules/operations/job-admission.ts` (HARD-07 F7-8) caps
  pending jobs per queue (operations 20,000; media 5,000;
  media-heavy 1,000; commerce 5,000; analytics 1,000; default 100)
  and throws at the cap. Known limitation, already filed by HARD-07:
  on Payload 3.90.2 the `jobs.queue` path bypasses collection hooks
  unless `jobs.runHooks`, and enabling `runHooks` breaks the runner —
  the hook fires on direct creates; the seam is a framework filing,
  not silently claimed as closed.
- **Temp files are disciplined.** Media/creator processing creates
  per-job directories with `mkdtemp` and removes them in `finally`
  (peaks, media-edit exports/stills, studio upload, synthetic dub,
  transcript assist, room-check). Local media writes pre-check disk
  capacity (`assertLocalMediaCapacity`).
- **Worker knobs are range-validated at boot.** Poll interval
  (1–60 s), stale-claim windows (1 s–24 h) and video concurrency
  (1–4) all refuse to start out of range.
- **Degraded modes exist for providers.** Mail and provider modes
  degrade to local sinks/emulators (sovereign-first invariant);
  `MESSAGING_HALT` stops outbound comms at their choke points
  (RC4-07). `status:operational` (HARD-10) degrades probe-by-probe
  instead of throwing when the stack is down.

## Gaps found (this pass closes them)

1. **Database pool bounds were implicit.** `src/payload.config.ts`
   passed `pool: { connectionString }` only. Library defaults ruled:
   pool max implicit (10), idle timeout a library choice, and
   `connectionTimeoutMillis` defaulted to **0 — wait forever** for a
   connection when the pool is saturated or the database is wedged.
   A database incident therefore presented as indefinite hangs
   across web and workers instead of bounded, clear failures. No
   statement-timeout option existed at all.
2. **No restart-on-unhealthy watcher shipped** (HARD-10 HC-85's
   forward filing). `docs/PRODUCTION_DEPLOYMENT.md` stated plainly
   that Compose does not restart unhealthy containers and that an
   external watcher was "not shipped": a hung worker stayed down
   until an operator happened to look.
3. **Queue occupancy had no operator signal.** The caps bound
   growth, but `status:operational` reported no queue depth, so a
   backlog approaching a cap was invisible until rejections began.
