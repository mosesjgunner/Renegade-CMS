# PERF-12 — Memory, CPU and low-resource deployment — RESULT

Base: fresh main `6474bf8` (fetched for this lane; PR #271's merge —
HARD-12 — is the tip; #273 had not merged). Branch
`v1-perf-12-appliance-envelope`. One local commit, parked unpushed.
PERF budgets were RATIFIED by the owner on Dec 10, 2026
(`perf-budgets-ratification-2026-12-10.md`): the promises and
zero-tolerance rows are law; the exact numeric values lock at the
frozen 1.0 candidate. This lane claims no budget PASS — PERF-15 is
the gate.

## Scope

Adopted PERF master plan §PERF-12 (define real deployment profiles;
apply aggregate and service-level cgroup constraints across
PostgreSQL, web, workers, reverse proxy, media subprocesses and OS
headroom; document swap policy and page-cache accounting; measure
idle/sustained memory, CPU, event-loop behavior; profile caches and
retained resources; tune concurrency/pools/cache bounds with
backpressure and explicit status; mixed workload, bursts, soak,
restart verification) plus the two filings PERF-11 expressly assigned
to this pass: **F-B11** (tmp intermediates unaccounted in storage
accounting) and **F-B12** (no subprocess RSS/CPU instrumentation).

Plan-vs-tree notes, verified before building:

- The plan file is filed as
  `v1-performance-master-plan-adopted-2026-12-05.md` (the lane
  brief's filename differed slightly).
- PERF-00 already built the envelope re-proof harness
  (`tests/perf-00/envelope-reproof.sh`) and runbook; its production
  legs are NOT RUN and stay NOT RUN here (below).
- PERF-11's branch is not in this base: its TailBuffer, tmp sweep
  (F-B8) and stream fixes live on `v1-perf-11-jobs-realtime`. This
  lane's F-B11 accounting is built to compose with that sweep (the
  sweep removes stranded directories; this accounting measures what
  is stranded, wherever it runs) and neither depends on the other's
  code.
- Before this lane, only two services carried any resource limit in
  `compose.production.yaml` (media-worker 768M, media-heavy 2G);
  postgres, web, the general worker and the account-mail worker were
  unlimited, so a single runaway service could take a small box down
  with it.

## Shipped

1. **F-B12 — subprocess RSS/CPU instrumentation.**
   `src/modules/core/subprocess-metrics.ts`: a `/proc` sampler that
   tracks a child process and its descendants — peak RSS (maximum
   sampled sum of VmRSS, with summed VmHWM as the upper-bound
   companion) and summed user+system CPU time — on an unref'd
   interval, plus `trackSubprocess(child)` and an aggregate combiner.
   Accounting is honest about its limits: no readable `/proc`, or a
   child that exits before any sample, reports
   `accountingSource: 'unavailable'` with zeros instead of invented
   figures. Adopted at the media lane's choke point:
   `LocalFfmpegVideoProcessor`'s ffprobe and all four ffmpeg commands
   are instrumented, the per-job aggregate (command count, peak RSS,
   total CPU, total wall) rides `process()`'s result, and
   `processVideoAsset` records it in the `video-process` job output —
   so every production transcode now leaves resource evidence in its
   job record. Bench: BENCH.md (a 6 s 360p transcode peaks at
   99,504,128 bytes RSS across 5 commands, 2,820 ms total CPU).
2. **F-B11 — pipeline tmp accounting.**
   `src/modules/operations/tmp-accounting.ts`: a bounded,
   never-throwing walk that accounts the 12 production `mkdtemp`
   prefixes (media peaks/video/probe, podcast render/conform/
   transcription, creator studio and its upload staging, room-check) —
   entries, bytes, oldest-entry age, per prefix, with truncation and
   unreadable counts. Longest-prefix matching keeps
   `renegade-video-probe-` out of `renegade-video-`; test-harness
   prefixes are deliberately excluded. `operational-status.ts` gains
   a `tmp` probe section next to the statfs disk probe, so the
   status report now separates "disk is filling" from "pipeline temp
   is leaking". A live reading on this rig found 0 stranded bytes
   (the `finally`-cleanup design working); correctness is pinned by
   fixture tests with exact byte totals.
3. **The envelope becomes configuration.** Every long-running
   service in `compose.production.yaml` now carries an explicit,
   env-overridable memory limit: postgres 384M, migrate 512M
   (one-shot), renegade-web 1280M, renegade-worker 384M,
   email-account-worker 256M — joining media-worker 768M and
   media-heavy 2G. Defaults are sized for Standard from the only
   whole-app measurements on record (H-06: all-modules app peak
   1,164 MB, PostgreSQL ~123 MB): the web limit clears the measured
   peak instead of guessing below it, and the Standard core set sums
   to exactly 2,048M of caps. The installer
   (`renderProductionConfig`) writes the Lean column (256M / 384M /
   960M / 192M / 128M) into `.env.production` for `profile=Lean`.
   A posture test (`perf12-envelope.test.ts`) parses the shipped
   compose file and fails if any long-running service loses its
   limit, if the web default drops below the H-06 measured peak, or
   if the core sums leave the documented envelope.
   `docs/PRODUCTION_DEPLOYMENT.md` documents the whole contract:
   per-service table, caps-are-guardrails-not-reservations, swap
   policy (swap does not raise a cgroup limit; sizing that needs
   swap is outside the envelope), page-cache accounting (cgroup
   current vs process RSS), the explicit 1 GB limitations, and the
   honest non-claims — media-heavy's own 2 GB limit means the Media
   profile is not, and is not claimed to be, a 2 GB profile.
4. **Cache / retained-resource audit (no code change).** Every
   module-level `Map` in `src/` was classified: module and extension
   registries (bounded by the registered set), per-request maps
   (storefront counts, community relation cache), run-scoped stores
   (legacy-migration), and the local emulator sinks (commerce POD
   emulator, editorial in-memory persistence) that sovereign-first
   design keeps behind provider boundaries — none is an unbounded
   production-path cache. The one watch item is identity's
   `keyCache` (keyed by issuer key id): bounded in practice by the
   set of issuers an installation actually talks to; recorded here,
   unchanged. Long-lived listener/interval hygiene was PERF-11's
   lane (its collaboration-stream fixes live on its branch) and is
   not duplicated.

## Already in place (verified, not rebuilt)

Pool bounds (HARD-11: `DATABASE_POOL_MAX` and friends, 7 pools × 10
under stock `max_connections`), queue admission caps that fail
loudly at the cap (the plan's backpressure-with-explicit-status, at
the queue layer), queue-depth history and near/at-cap alerting in
the status report (HARD-12), worker concurrency/poll/heartbeat
bounds validated at boot, and the PERF-00 envelope harness +
runbook. PERF-12's contribution is the missing memory dimension:
per-service caps, per-subprocess measurement, per-prefix temp
accounting.

## Gauntlet (local, this tree)

- format:check repo-wide (pinned Prettier 3.6.2): **PASS**
- lint (`eslint . --max-warnings=0`): **PASS**
- typecheck (`NODE_OPTIONS=--max-old-space-size=4096`): **PASS**
- unit (`npm test`): **PASS — 484 files / 3,923 tests, 0 failed**
  (includes the 17 new/extended PERF-12 tests: subprocess metrics,
  tmp accounting, envelope posture, bench, installer Lean envelope)
- integration (dedicated `perf12_release_acceptance`, fresh-migrated
  195/195): rc318-video-live, operations-jobs — **PASS** (4 passed,
  1 skipped: the pre-existing icecast2 real-server leg, which skips
  by name on rigs without icecast2). The fresh migration of the
  dedicated DB from empty is this lane's fresh-migration leg.
- privileged-call ratchet: **PASS** — baseline untouched at 613
  entries; the new modules add zero entries (no `process.env` reads,
  no `overrideAccess`, no `payload.db` in either new module).
- No types regeneration needed: no collection or schema changed.
  `next-env.d.ts` churn from the typecheck harness was reverted.

## NOT RUN

- Production build and browser journeys — NOT RUN locally (rig OOM;
  GitHub CI is the arbiter), same as every prior lane on this rig.
- The envelope production legs (Lean @ 1 GB, Standard @ 2 GB,
  whole stack under enforced cgroup caps on the production
  artifact), the mixed-workload soak/burst/restart-settling runs,
  and production event-loop/GC profiling — NOT RUN. Rig limits are
  PERF-00's recorded findings: no production build, no Docker, and a
  sandbox cgroup that does not enforce caps. The unblock path is
  unchanged (`docs/v1/perf/evidence/PERF-00/ENVELOPE-REPROOF-RUNBOOK.md`,
  CI job or build-capable host). This lane deliberately does not
  convert those NOT RUNs into claims: the caps and instrumentation
  shipped here are what those legs will judge.
- The compose file's first live execution (`docker compose up` with
  the new limits) — no Docker on this rig; the YAML is proven by
  parse + posture test only.

## Filed forward

- **PERF-13** (build/install): first live execution of the envelope
  — `docker compose config` + `up` with the new limits on a Docker
  host belongs with installation proof; the envelope legs' CI-job
  variant (PERF-00 runbook §CI) can be wired there.
- **PERF-14** (regression infrastructure/soak): queue-stability and
  appliance soak; F-B12 adoption at the remaining spawn sites —
  podcast render (`render.ts`, `leveling.ts`, render `video.ts`),
  media peaks, podcast audio-health, creator-studio
  transcript/dub, live relay — using the shipped sampler; event-loop
  delay instrumentation for the web process;
  per-container tmp accounting (the status probe reads the host temp
  root; container workers stage in container `/tmp`).
- **PERF-15** (final gate): the full-appliance envelope legs on the
  frozen candidate per the PERF-00 runbook, judged against the
  ratified promises, with this lane's caps and instrumentation as
  the configuration under test.
- Restated, not owned here: F-B7 (no mid-render cancellation) and
  F-B9 (inert queue-admission hook) remain PERF-11 filings.
