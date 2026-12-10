# PERF-10 — BENCH

Harness: `bench-perf10.tsx` in this directory (run during the lane
from `tests/unit/` under vitest; the mock-payload + local-storage
pattern follows `tests/unit/med-03-variant-engine.test.ts`, with real
Sharp and the real `processAssetVariants`). Rig: shared VM, 1.5 CPU /
~6 GB, Node 24, Sharp 0.35.5 / libvips 8.18.7, ffmpeg 8.1.2.

## Fixtures (pinned)

- Image: 4000×3000 noise JPEG generated from a seeded PRNG raw buffer
  (mulberry-style; sharp's built-in noise is unseeded and produced a
  different fixture per process — that first pair of runs was
  discarded for comparison). 10,509,979 bytes,
  `sha256:52aefd692a4a8ab73d2f8dae5e5c90af8b2572115dee0fea7062d4ec4f89b18c`.
  Full catalog = 7 recipes × formats = 20 renditions.
- Video: 3 s 1280×720 testsrc2 + 440 Hz sine, libx264/aac.
  1,038,917 bytes,
  `sha256:2270b4a6b71c8b56f4b23d39edc5e512640887b8648b3b79ac2a8af5fc50664a`.

## Results

| Measurement                         | Before (base `aa7161e`)                             | After (this lane)                             |
| ----------------------------------- | --------------------------------------------------- | --------------------------------------------- |
| Cold full-catalog run               | 298,925 ms                                          | 149,423 ms                                    |
| Repeat (warm) run, identical inputs | 294,571 ms, 20 record updates, 0 blob creates       | 786 ms, 0 record updates, 0 blob creates      |
| Cold output total                   | 6,775,364 bytes                                     | 6,775,364 bytes (identical)                   |
| Warm result checksums               | —                                                   | equal to cold checksums (asserted in-harness) |
| Single hero/AVIF encode             | not isolated on base (see note)                     | 46,455 ms (57 s worst across all runs)        |
| Video process (3 s 720p)            | 12,176 ms                                           | 5,240 ms                                      |
| Video outputs                       | baseline/hls/poster/contact-sheet/segment checksums | byte-identical checksums                      |

## Reading the numbers honestly

- **The warm-run comparison is the lane's claim** and it is not close:
  before, a repeat run cost the same as a cold run (~295 s of pure
  re-encoding); after, it costs 0.8 s of lookups and storage reads —
  a >99% reduction in repeat-run work, reproduced at 1,113 ms in an
  earlier after-run. Task retries, stale-claim recoveries and
  re-queues now reuse finished renditions instead of re-encoding
  them; only `force`, a crop/focal change, a recipe change or a
  missing storage object re-encodes (all four proven in
  `tests/unit/perf10-media-bounds.test.ts`).
- **Cold timings are NOT comparable across runs on this rig.** The
  deterministic video fixture — identical input, byte-identical
  outputs every time — took 3.4 s, 5.2 s, 6.4 s and 12.2 s across
  the four bench executions: host CPU availability varies ~3.5×
  between runs on the shared VM. The apparent cold "improvement"
  (299 s → 149 s) is inside that variance and is **not claimed**.
  The `resolveWithObject` change removes one metadata decode per
  encode by construction; its isolated effect was not measurable
  above the host noise.
- The base-tree bench process exited 1 only because the image bench
  test reached its own 600 s harness timeout during the final
  single-encode step (base cold + warm alone took 594 s under
  contention). Every reported base number was printed before that
  point and is complete; the base single-encode isolation is the
  only missing cell, and the after-tree worst observed (57 s) is
  what sized the 120 s pipeline timeout.
