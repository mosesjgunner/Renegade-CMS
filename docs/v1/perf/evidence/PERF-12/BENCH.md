# PERF-12 — BENCH

Harness: `bench-perf12.tsx` in this directory (run during the lane as
`tests/unit/perf12-bench.test.ts` under vitest; preserved here as the
measurement record, not a threshold gate). Companion unit tests:
`tests/unit/perf12-subprocess-metrics.test.ts`,
`tests/unit/perf12-tmp-accounting.test.ts`,
`tests/unit/perf12-envelope.test.ts`.

## F-B12 — subprocess attribution, end to end

Fixture: 6 s of 640x360 `testsrc2` at 24 fps plus a 440 Hz sine,
encoded by the rig's ffmpeg (lavfi-generated, so the bytes are a
function of the generator, not of a stored file). The fixture runs
through the production path — `LocalFfmpegVideoProcessor.process()`
with `localVideoRecipe` — which now instruments every spawn (ffprobe

- the four ffmpeg commands) with the `/proc` sampler from
  `src/modules/core/subprocess-metrics.ts`.

Method: the sampler polls the child tree every 50 ms (10 ms in the
unit hog test), summing VmRSS / VmHWM and utime+stime across the
child and its descendants. Peak RSS is the maximum sampled sum — a
sampled lower bound on the true peak; the summed VmHWM column is the
companion upper bound. CPU is the tree's summed user+system time at
the final sample (USER_HZ = 100). Figures are reported, not
thresholded; the gated assertions are the deterministic facts
(accounting source is `proc`, exactly 5 commands report, every figure
positive, outputs produced).

Results (this rig: shared VM, ~1.5 CPU / ~6–8 GB, Node 24, system ffmpeg):

| Command           | Peak RSS (bytes) | Peak RSS     | CPU (ms)  | Wall (ms) | Samples |
| ----------------- | ---------------- | ------------ | --------- | --------- | ------- |
| ffprobe           | 41,877,504       | 39.9 MiB     | 50        | 307       | 4       |
| baseline encode   | 99,504,128       | 94.9 MiB     | 1,160     | 2,794     | 30      |
| HLS encode        | 98,103,296       | 93.6 MiB     | 1,220     | 3,203     | 33      |
| poster frame      | 57,966,592       | 55.3 MiB     | 130       | 712       | 8       |
| contact sheet     | 62,930,944       | 60.0 MiB     | 260       | 1,325     | 15      |
| **Job aggregate** | **99,504,128**   | **94.9 MiB** | **2,820** | **8,341** | —       |

Reading: a short 360p transcode's subprocess footprint peaks under
100 MB — an order of magnitude below the media-heavy service's 2 GB
limit, which is sized for long, large-raster work, not this fixture.
The point of the bench is that the number now exists per job (it is
recorded in the `video-process` job result), not that this fixture's
number generalizes. Sampler self-proof: the unit hog test (a Node
child retaining 48 MB of touched heap + a 400 ms busy loop) reports
peak RSS ≥ 48 MB and CPU ≥ 200 ms deterministically.

## F-B11 — tmp accounting, live reading

`accountPipelineTmp()` against this rig's shared `/tmp` at lane time
returned 0 entries / 0 bytes: every pipeline directory on this box
had been removed by its owner's `finally` cleanup, which is the
designed behavior — stranding happens only on SIGKILL. The accounting
exists so that when stranding does happen, the bytes are attributed
(by prefix, with the oldest entry's age) in `status:operational`
instead of masquerading as media growth. Correctness is pinned by
the fixture tests (exact byte totals per prefix, longest-prefix
match, truncation flag, dangling-symlink tolerance).

## What was NOT measured here

- The whole-appliance envelope legs (Lean @ 1 GB, Standard @ 2 GB
  against the production standalone artifact under an enforced
  cgroup cap, with PostgreSQL + workers + proxy in the accounting)
  remain **NOT RUN** — the same rig limits PERF-00 recorded: this VM
  cannot run the production build (OOM), has no Docker, and its
  sandbox cgroup does not enforce caps (a 320 MB allocation survived
  a 64 MB scope in PERF-00's self-test). The unblock path is
  unchanged: `docs/v1/perf/evidence/PERF-00/ENVELOPE-REPROOF-RUNBOOK.md`
  on a build-capable host or as a CI job. PERF-12 adds the
  per-service caps and the instrumentation those legs will judge;
  it does not re-claim the legs.
- Mixed-workload soak, burst recovery and post-restart memory
  settling against the production artifact — same rig block; the
  queue-stability portion is PERF-14 scope, the final full-appliance
  suite is PERF-15's.
- Event-loop delay / GC profiling of the production web process —
  requires the production artifact; NOT RUN here.
