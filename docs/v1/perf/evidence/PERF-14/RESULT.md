# PERF-14 — Load testing and permanent regression infrastructure: RESULT

**Base:** fresh GitHub main `6474bf89e99f10f754eb4c2171ada1092a292311`
(merge of #271 HARD-12). **Branch:** `v1-perf-14-regression-infra`.
One local commit, parked — no push, no PR (owner's tap).

**Scope:** plan §PERF-14 plus three verified filings — PERF-11's
queue-stability soak / backlog-recovery timing; PERF-12's F-B12
adoption at the remaining spawn sites, web event-loop
instrumentation, and per-container tmp accounting; PERF-13's
envelope-results fold-in. PERF-11 (`c6d0cac`), PERF-12 (`9805ac1`)
and PERF-13 (`1f16f3f`) are parked UNMERGED; this lane builds on main
only (composition notes where their surfaces are touched).

## What was built

### 1. Queue-stability soak / backlog-recovery (PERF-11 filing)

`src/scripts/perf14-queue-soak.ts` — a measurement vehicle in the
hard12-drills pattern (refuses any database without the `perf14` /
`_release_acceptance` scratch marker). Per run it enqueues 120
`operations-heartbeat` jobs + 12 `operations-forced-failure` poison
jobs (the shipped retry-proof task: 2 attempts, exponential backoff,
terminal error) and drains through the sanctioned
`runOperationsQueueOnce`, sampling depth every ~250 ms. All
measurements are scoped to the job ids the run created — the first
smoke run showed why: the sanctioned drain also runs
`handleSchedules`, which materializes due scheduled jobs system-wide,
and not-due workflow rows would otherwise poison the depth signal.

**Results (3 comparative runs, dedicated `perf14_release_acceptance`,
fresh-migrated 195/195; full metrics in `soak-metrics.json`):**

|                               | Run 1                    | Run 2                    | Run 3                    |
| ----------------------------- | ------------------------ | ------------------------ | ------------------------ |
| Backlog at drain start        | 132                      | 132                      | 132                      |
| Drain wall (ms)               | 39,024                   | 38,674                   | 38,941                   |
| Drain cycles                  | 120                      | 120                      | 120                      |
| Healthy completed             | 120/120                  | 120/120                  | 120/120                  |
| Poison terminal               | 12/12                    | 12/12                    | 12/12                    |
| Pending after                 | 0                        | 0                        | 0                        |
| Job wait p50 / p95 / max (ms) | 21,000 / 37,000 / 39,000 | 19,000 / 37,000 / 39,000 | 19,000 / 37,000 / 39,000 |

Drain-wall variance across runs is < 1% (median 38,941 ms).
Recovery invariants — every healthy job completes, every poison job
reaches its terminal error state, the queue returns to empty — held
on every run. Findings, reported as measured:

- Throughput for this workload is ~3.1 jobs/s, and the shape is
  structural: the heartbeat task's singleton concurrency key
  (`operations.heartbeat`) admits exactly one completion per drain
  cycle through the sanctioned runner (120 cycles for 120 jobs).
  That is the shipped behavior for singleton-keyed tasks, recorded
  here as the backlog-recovery baseline; a backlog of _unkeyed_ work
  drains in full batches of 10 per class per cycle.
- Job-wait figures carry second-level clustering (job timestamps
  land on whole seconds in this configuration); they are reported
  with that caveat, not smoothed.
- Load shedding: the HC-103 assessor was recorded against the
  backlog under both the shipped operations cap (20,000 →
  `nearCap: false` at 132 pending) and a tightened cap via the
  supported `JOBS_QUEUE_CAP_OPERATIONS=100` override (→
  `nearCap: true`). Admission _refusal_ on the `jobs.queue` path is
  NOT claimed: the collection admission hook remains inert there
  (PERF-11 F7-8, a Payload framework limitation) — the assessor is
  the shipped shedding signal, and the gap stays filed to PERF-15.

### 2. F-B12 adoption at the remaining spawn sites (PERF-12 filing)

PERF-12's sampler (`src/modules/core/subprocess-metrics.ts`) is
copied **byte-identical** from the parked PERF-12 lane, so the two
lanes merge without a conflict on the shared module; PERF-12's own
unit tests came with it (renamed `perf14-*`, labels noting the
adoption). Adoption at every site the filing named:

- **Podcast render** (`render.ts`): `runCommand`, the PCM
  cross-check spawn (`measureMasterPcm`) and `probeAudioFile` take a
  metrics sink; `renderEdlToFiles` threads one sink through every
  subprocess it spawns — render graph, loudnorm passes, PCM checks,
  source health (`measureFileHealth` sink), lane leveling
  (`measureAllLanesDetailed` sink) and output probes — and reports
  `RenderResult.subprocess` (aggregate).
- **Leveling** (`leveling.ts`): `runMeasure` tracked; sink threaded
  through `measureLaneLoudness` / `measureAllLanesDetailed` /
  `measureAllLanes`.
- **Render video** (`render/video.ts`): `runCommand` +
  `probeMediaFile` tracked; `VideoRenderResult.subprocess`.
- **Media peaks** (`peaks.ts`): decode tracked; sink threaded through
  `generatePeaksForBytes` / `generatePeaksForAsset`; the
  `media-peaks` job output gains `subprocessPeakRssBytes`,
  `subprocessCpuMs`, `subprocessWallMs` (+3 outputSchema fields; 0
  commands on the idempotent stored-peaks path, which spawns
  nothing).
- **Podcast audio-health** (`audio-health.ts`): both spawns (ffprobe
  shape probe, ffmpeg PCM decode) tracked via the `measureFileHealth`
  options sink.
- **Creator-studio transcript/dub**: the local-command branches ran
  through promisified `execFile`, which hides the child from the
  sampler. New shared helper `src/modules/core/tracked-exec.ts`
  preserves execFile's exact semantics (options, timeout, maxBuffer,
  error object) while tracking; both adapters use it and log the
  aggregate through `payload.logger` (`creator.transcript_assist.
subprocess`, `creator.synthetic_dub.subprocess`).
- **Live relay** (`relay-process.ts` / `relay.ts`): the spawner
  tracks the long-lived ffmpeg; the handle gains an optional
  `subprocessMetrics()`, and the supervisor records
  `RelayHealth.lastSubprocess` when a process exits.

Spawn sites NOT in the filing's named set (conform-service,
transcription, cleanup, ingest-pump's `mkfifo`, media-edit-render,
submission-source, capture-service) were left untouched and are
listed here so the remaining surface is explicit, not implied done.

Proof: `tests/unit/perf14-subprocess-adoption.test.ts` — 6/6 PASS
with real binaries (render probe 1 command, peaks decode 1,
audio-health 2, relay spawner tracked to exit, tracked execFile
success + error paths). The full render path is additionally covered
by the pod13-render integration suite (PASS).

### 3. Web event-loop instrumentation (PERF-12 filing)

New `src/modules/core/event-loop.ts`: a `perf_hooks`
`monitorEventLoopDelay` singleton exposing mean/p50/p95/p99/max
delay snapshots. Before the first sample exists the histogram
reports NaN percentiles — the snapshot reports `available: false`
in that window rather than dressing no-reading up as zeros.

Surfaced as `web.eventLoop` in the operator diagnostics snapshot
(`buildOperationsDiagnostics`, both the healthy and degraded return
paths). The public health route is deliberately untouched: HC-114
pins it to exactly `{ status: 'live' }`, and event-loop internals
are operator information. Tests: `perf14-event-loop.test.ts` —
shape/ordering plus a real-stall proof (an 80 ms synchronous block
shows up in `maxMs`); the two diagnostics fixture literals that
enumerate the `web` shape were updated in this delivery.

### 4. Per-container tmp accounting (PERF-12 filing)

PERF-12's `src/modules/operations/tmp-accounting.ts` is copied
**byte-identical** (same composition reasoning as the sampler; its
tests came with it). New `src/modules/operations/container-tmp.ts`
is the container half: the bounded `du -sk` enumeration command the
status tool execs inside a container, plus its parser, sharing the
pipeline prefix table. Container figures are flagged
`approximate: true` (du reports allocated KiB, not exact bytes);
the host read stays exact.

`status:operational` gains a `tmp` section inside the standard
per-probe degradation wrapper: exact host accounting plus one
account per running compose service. Local smoke on this rig: the
section emits with the host half live (0 stranded entries at smoke
time — the pipelines' finally-cleanup is working) and the container
half empty because the `services` probe itself errors (no Docker on
this rig). **The container leg is therefore NOT RUN locally**; it
executes wherever the composed deployment runs, and its parser is
unit-proven (5/5, including the longest-prefix `renegade-video-probe-`
case).

### 5. Permanent regression infrastructure (plan core)

Consolidated into the existing verification architecture — no
competing gate:

- `scripts/performance/regression-record.json` — the single
  machine-readable record: 10 budgets (ratified package; baseline /
  candidate / status each), 6 deterministic ratchets, 6
  workload-profile coverage rows, the envelope section, the soak
  summary, and 2 exceptions (owned, justified, time-bounded).
- `scripts/performance/report.mjs` (`npm run perf:report`) — renders
  the record as the concise markdown report in
  `regression-report.md` (this evidence folder).
- `scripts/performance/check-regression.mjs`
  (`npm run check:regression`) — the consolidated deterministic
  gate: record self-consistency (a `pass` requires evidence, a
  `not-run`/`blocked` requires a reason, exceptions must be owned
  and time-bounded, ratchet commands must exist), then the four
  ratchet CLIs, then the presentation-bundle gate when a build tree
  exists — reported **SKIP with reason** when it does not, never as
  a pass. Noisy host-dependent measurements (latency, soak,
  envelope) are deliberately not hard-asserted here; they live in
  the record as evidence.
- `verify:release` gains a `regression ratchets` stage (after
  typecheck), so the deterministic subset runs on every PR inside
  the existing gate.

**Gate-detection proofs** (acceptance: gates must demonstrably
detect regressions) — full transcripts in `gate-detection.md`:
synthetic import cycle → rejected by name; synthetic
`overrideAccess` → rejected; synthetic `'use client'` → `payload`
import → rejected (boundary rule B); mutant record claiming an
unevidenced pass → rejected by the consolidated gate. Every
mutation was removed after its proof and the gate returned to
green. The oversized-bundle mutation proof is NOT RUN (no build
tree exists on this rig to mutate; the bundle gate executes
against CI builds).

### 6. PERF-13 filing — envelope results fold-in

The record's envelope section carries the filing's state honestly:
the vehicle (`.github/workflows/envelope.yml`) exists only in the
parked PERF-13 lane, **no dispatch has ever run, so there are no
results to fold in yet**. When a dispatch produces verdicts they
join the record at that section. A weekly scheduled dispatch was
NOT added — the filing itself conditions it on manual runs being
proven first.

## Registration / baseline deltas

- Privileged-call baseline: 613 → **614** entries, deliberate, set-
  compare zero drops (the +1 is this lane's soak script:
  `src/scripts/perf14-queue-soak.ts`, `processEnv` ×7, with a
  file-specific justification; the baseline diff is exactly +6
  lines). Every other new module carries zero privileged patterns
  by construction (no `process.env`, no `overrideAccess`, no
  `payload.db`).
- Job registration change: the `media-peaks` task output schema
  gains 3 fields (above). No new task, collection, or migration;
  no types regeneration required.
- Test fixtures enumerating changed shapes were updated in this
  delivery: `operations-diagnostics.test.ts`,
  `uxi11-guided-operations.test.ts` (diagnostics `web.eventLoop`),
  `podcast-studio-live.test.ts` (`RelayHealth.lastSubprocess`),
  `podcast-studio-video.test.ts` (`VideoRenderResult.subprocess`).

## Gauntlet (final tree, suites strictly solo)

- format:check (repo-wide, pinned Prettier 3.6.2): **PASS**
- lint (`eslint . --max-warnings=0`): **PASS**
- typecheck (`NODE_OPTIONS=--max-old-space-size=4096`): **PASS** (0 errors)
- unit (`npm test`): **PASS — 485 files / 3,931 tests, 0 failed**
  (includes 25 new tests: sampler 4, tmp accounting 4, adoption 6,
  event-loop 2, container-tmp 5, diagnostics/relay/video fixture
  updates)
- integration (dedicated `perf14_release_acceptance`, fresh-migrated
  195/195): operations-jobs, pod13-render, pod16-live-relay,
  med-04-podcast-acceptance, pod14-intelligence,
  hard07-media-render-recovery, hard07-operations-fairness —
  **PASS, 7 files / 28 tests**
- fresh-migration acceptance (`test:migrations:fresh`): **PASS**
- consolidated regression gate (`check:regression`): **PASS**
  (bundle gate SKIP-with-reason, no build tree)
- soak: **PASS** (invariants held on all 3 runs; metrics attached)

A VM replacement landed mid-gauntlet (PostgreSQL service and the
acceptance database wiped). The first integration attempt against
the dead database is recorded as an invalid run, not a result; PG
was rebuilt (role + database from `18b-mig.env`), the database
re-migrated 195/195, and the suites re-run green.

## NOT RUN

- Production build and browser journeys — NOT RUN locally (rig
  OOM); this delivery's CI is the arbiter. The new `verify:release`
  stage first executes there.
- Mixed HTTP workload profile, envelope production legs
  (Lean@1G / Standard@2G), latency budgets (public/admin p95),
  artifact-size budget — NOT RUN, each recorded as `blocked` /
  `not-run` with its reason in the regression record (exception
  EX-P14-2). Vehicles exist (CI `verify:release`; envelope workflow
  in the PERF-13 lane); PERF-15 judges them on the frozen candidate.
- Per-container tmp leg — NOT RUN locally (no Docker); parser
  unit-proven, host half smoke-proven.
- Oversized-bundle gate-detection mutation — NOT RUN (no build
  tree to mutate); see `gate-detection.md`.

## Composition notes (parked lanes)

- `subprocess-metrics.ts` and `tmp-accounting.ts` are byte-identical
  to PERF-12's parked copies: merging PERF-12 later cannot conflict
  on those files. PERF-12's `operational-status` tmp probe and this
  lane's extended probe both write the status script — expect a
  deliberate union there at merge time (this lane's version is the
  superset: host + containers).
- PERF-12's compose/installer envelope work and PERF-13's
  `envelope.yml` remain in their lanes; the regression record cites
  them as filed evidence, not as merged fact.

## Filed forward to PERF-15 (final gate)

1. Run the full regression record against the frozen candidate:
   every `not-run` budget (public/admin p95, initial JS, artifact,
   leakage, OOM) converts to a measured verdict or a formally
   accepted exception — never a silent carry-over.
2. Dispatch the envelope workflow (once PERF-13 merges) on the
   frozen candidate; fold its verdict JSONs into the record's
   envelope section; only then consider the weekly schedule.
3. Run the mixed HTTP workload profile (public reading, admin,
   search, publishing, checkout, community, campaigns, uploads,
   media jobs) against the candidate build.
4. F7-8 remainder: admission refusal does not fire on the
   `jobs.queue` path (Payload runHooks limitation). The soak's
   assessor evidence is the interim shedding signal; PERF-15
   records the owner's accept-or-fix decision.
5. Remaining uninstrumented spawn sites (conform-service,
   transcription, cleanup, media-edit-render, submission-source,
   capture-service, ingest-pump) — adopt the sampler or formally
   accept the gap at the gate.
6. Singleton-keyed backlog shape: the soak's 1-completion-per-cycle
   finding for concurrency-keyed tasks is the recovery baseline;
   PERF-15 re-runs the soak on the candidate and compares.
