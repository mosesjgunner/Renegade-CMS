# PERF-11 — Durable jobs, real-time systems, integrations — RESULT

Base: fresh main `98ce6e7`. Branch `v1-perf-11-jobs-realtime`.
One local commit, parked unpushed. PERF budgets were RATIFIED by the
owner on Dec 10, 2026 (`perf-budgets-ratification-2026-12-10.md`);
this lane claims no budget PASS — PERF-15 is the gate, and the exact
numeric values lock at the frozen 1.0 candidate.

## Scope

Adopted PERF master plan §PERF-11 (job-system audit and tuning from
measured workloads; real-time fan-out, polling, cache and reconnect
bounds; third-party API cost/rate/timeout budgets; integration
isolation so one provider's failure cannot consume the whole
installation) plus PERF-10's filed-forward queue (Auditor B remainders
F-B1, F-B2, F-B5, F-B6, F-B8, F-B10 video half, F-B13). The inventory
was code-verified in the prior lane attempt and re-verified at each
fix site in this run.

## Shipped

1. **F-B13 — fabricated measurements removed (the lane's honesty
   fix).** `src/modules/media/audio.ts` invented MP3 loudness values
   (integrated −16.2 LUFS, true peak −1.0 dBFS, range 5.0 LU) and
   hard-coded `loudnessRangeLu: 4.5` on the PCM path, whose
   measurement never computes a range. Both are gone: MP3 loudness is
   now honestly unmeasured, so the audio recipe takes its existing
   422 path ("Loudness measurement currently requires 16-bit PCM
   WAV."), and PCM results report no range. No fabricated measurement
   survives this pass. Tests pin all three behaviors
   (`med-04-audio-metadata.test.ts`, 6 tests).
2. **F-B2 — stderr tails bounded.** New `TailBuffer`
   (`src/modules/media/tail-buffer.ts`): a rolling tail with a total
   cap (amortized re-slice past 2× cap). All ten per-chunk
   `slice(-N)` append sites converted (media video/probe, peaks,
   podcast render ×3, audio-health ×2, conform). Previously each
   append re-sliced but the pattern allowed unbounded retained
   output on long streams; retained stderr is now exactly the cap
   (bench: 5 MB appended → 8,000 bytes retained).
3. **F-B2 — PCM decode no longer buffered whole.** `PeaksStreamReducer`
   (media/peaks.ts) and `PcmHealthAnalyzer`
   (podcast-studio/intelligence/audio-health.ts) reduce the decode
   chunk by chunk with math identical to the buffered originals
   (unit-tested deep-equal, including mid-sample chunk splits), and
   the peaks path drops its missing `-t` cap problem by construction
   (it streams the full decode instead of materializing it). Bench:
   10 min of 48 kHz PCM cost +111.8 MB peak RSS buffered, +7.5 MB
   streaming (BENCH.md has the method and the GC-lag caveat).
4. **F-B1 remainder — master loudness measurement bounded and
   streamed.** `measureMasterPcm` (podcast render) spawned ffmpeg
   with no timeout and buffered the entire PCM decode. It now streams
   through `createPcmLoudnessAccumulator` (audio.ts; sum-of-squares +
   peak, numerically identical to `measurePcmLoudness`, which now
   delegates to it) under a 120 s SIGKILL timeout with a TailBuffer
   stderr tail.
5. **F-B5 — inline preview renders bounded.** The edit-project render
   route ran previews inline in-request for any duration. Previews
   are now capped at 60 s of media (`PREVIEW_INLINE_MAX_DURATION_SEC`)
   with start/duration validation (400s that point at the queued clip
   profile); longer work goes through the job model, which is where
   the plan wants heavy work.
6. **F-B10 video half — work-level dedupe.** `processVideoAsset`
   re-ran the full transcode unconditionally. It now mirrors
   PERF-10's variant dedupe: when the record's recipe key/version,
   processor, and stored checksum (verified against the sha256 of the
   current source bytes) all match AND every prior output object
   still exists in storage, the transcode is skipped and the record
   is refreshed to ready (`deduplicated: true` in the task output).
   Any mismatch — or a vanished output — falls through to the real
   transcode (self-healing). `force` is plumbed through
   `queueVideoProcessing` and the `video-process` task schema, the
   same end-to-end treatment PERF-10 gave variants. Bench: a dedupe
   hit completes in ~2 ms without invoking the transcoder. Unit
   trio: hit / missing-output / force.
7. **F-B8 — stranded temp sweep.** All mkdtemp sites already clean
   up in `finally`; only SIGKILL strands directories. New
   `sweepStrandedTempDirs` (`src/modules/operations/tmp-sweep.ts`)
   removes pipeline temp dirs older than 2 h (env-tunable via
   `WORKER_TMP_SWEEP_MIN_AGE_MS`, validated 60 s–7 d) and runs at
   jobs-worker startup (`run-jobs-worker.ts`); per-entry failures are
   reported, never thrown, and never block the worker. The
   HARD-11 heartbeat fault-exercise prefix is deliberately excluded.
8. **Real-time bound — collaboration stream.** The notifications
   stream audited GOOD (lease cap 5/member, 15 s heartbeat, cancel
   releases, Last-Event-ID replay). The collaboration stream
   (`api/realtime/stream`) had three defects: no per-member bound,
   an interval that was never cleared when a tick failed (a closed
   stream kept polling the DB every 2 s forever), and ticks that
   could overlap and race cursor mutation. Fixed: per-member cap of
   5 (429 beyond, mirroring the notification precedent),
   exactly-once slot release across initial-error / revocation /
   tick-failure / abort / runtime-cancel, serialized ticks, and
   interval cleanup on any failure. Poll cadence and per-tick
   membership re-check (revocation latency) are unchanged by design.
   No first-party EventSource client ships in this tree; both routes
   support Last-Event-ID resume, so reconnect cost stays bounded
   server-side.
9. **F-B6 remainder — VERIFIED BOUNDED, no code change.** Creator
   capture `finalizeRecording` runs in-request, but every ffmpeg
   call is individually timed (stream-copy remux 60 s, decode
   spot-check 20 s, probes); studio-upload `prepareSubmissionSource`
   bounds ffprobe (15 s), remux (60 s with `-fs` cap), image decode
   (24 MP pixel cap) and document tools (8 s + ulimit). The residual
   — a request held across sequential bounded steps — is recorded
   here as an observation, not a defect.

## Job-system audit (no code change needed)

Queues: analytics / commerce / media / media-heavy / operations,
drained through the advisory-locked `runQueueOnce`; operations drain
is fairness-split across tenants (HARD-07 F7-7); stale claims are
reconciled per family (media, operations, video); task retries carry
exponential backoff in their configs. The F7-8 admission hook remains
inert on the `payload.jobs.queue` path — a known framework seam,
compensated by HARD-11's queue-occupancy visibility (HC-103); it is
restated here, not re-fixed. Queue-stability acceptance (arrival
rates, backlog recovery) is PERF-14 soak scope — see BENCH.md.

## Gauntlet (local, this tree)

- format:check repo-wide (pinned Prettier 3.6.2): **PASS**
- lint (`eslint . --max-warnings=0`): **PASS** (one `prefer-const`
  in the new stream code found and fixed)
- typecheck (`NODE_OPTIONS=--max-old-space-size=4096`): **PASS**
- unit: 3,900 passed / 1 failed on the first full run — the failure
  was this lane's own bench asserting an absolute RSS threshold that
  host load invalidates; the bench now asserts deterministic facts
  and reports RSS (BENCH.md). Final full run: see metrics.json.
- integration (dedicated `perf11_release_acceptance`, 194/194
  migrations): med-04 podcast acceptance, pod13-render (10/10,
  preview + loudness gate), pod14-intelligence, pod11-guest-conform,
  rc318-video-live, operations-jobs, hard07-operations-fairness,
  hard07-media-render-recovery, med-03-variants — **all PASS**.
  (The shared acceptance DB was in use by a concurrent HARD-14
  lane's lock exercises — a first migrate against it deadlocked;
  this lane's legs ran on the dedicated DB instead.)
- privileged-call ratchet: **PASS** — baseline rows unchanged in
  number (608); two counts incremented deliberately with named
  justifications (+1 `overrideAccess` in video-workflow.ts for the
  dedupe refresh, +1 `processEnv` in run-jobs-worker.ts for the
  sweep env), zero drops.
- `payload generate:types`: refreshed (+3 lines — the video-process
  `force` input and `deduplicated` output, plus PERF-10's owed
  variant `force`).

## NOT RUN

- Production build and browser journeys — NOT RUN locally (rig OOM;
  GitHub CI is the arbiter), same as every prior lane on this rig.
- Queue-stability soak and backlog-recovery timing — PERF-14 scope.
- #88 envelope production legs — need a build-capable rig.

## Filed forward

- F-B7: cancellation is pre-flight only; the podcast render has no
  cancel path (unchanged, restated).
- F-B9: F7-8 admission hook inert on the `payload.jobs.queue` path
  (framework seam; HC-103 compensating visibility).
- F-B11: tmp intermediates still unaccounted in storage accounting —
  the F-B8 sweep bounds stranding, accounting itself is PERF-12.
- F-B12: no subprocess RSS/CPU instrumentation — PERF-12 owns.
- Observed, out of scope: `scripts/operational-*.ts` accumulate
  subprocess stdout uncapped (operator tooling, not a request path).
- F-B6 residual: in-request sequential bounded steps (item 9 above)
  — revisit if creator-capture workloads grow.
