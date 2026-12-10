# PERF-10 — Media processing and creator tools — RESULT

Base: fresh main `aa7161e`. Branch `v1-perf-10-media-processing`.
One local commit, parked unpushed. Budgets PROVISIONAL throughout —
this lane measures and reports; it claims no budget PASS.

## What the lane did

The adopted plan's PERF-10 scope (benchmark creator media workloads;
bound decoded pixels, subprocess concurrency/timeouts and temp use;
move/keep heavy work in the job model; deduplicate transformations by
source identity + recipe + settings; cancellation/cleanup/retry/
backpressure; preserve quality, metadata, authorization) was audited
against the tree first. The core media lane turned out to be well
built in several respects — variants are worker-owned, uploads are
sniffed and size-capped, video transcodes carry timeouts and abort
signals, podcast render/transcription/conform spawns are bounded —
and the audit concentrated on the places where the bounds and the
deduplication were actually missing. Every load-bearing audit claim
below was re-verified on the tree by the coordinator.

## Shipped

1. **Repeat variant generation no longer re-encodes** (`src/modules/
media/variants.ts`). `processAssetVariants` previously ran the full
   Sharp encode for every (recipe × format) — 20 encodes for the full
   catalog — and only afterwards checked whether the output blob or
   variant record already existed. Any task retry, stale-claim
   recovery or re-queue therefore cost a complete generation (bench:
   a repeat run cost the same ~295 s as the cold run on the pinned
   fixture). The variant-record lookup now happens BEFORE encoding,
   and a rendition is reused when every generation input provably
   matches: the record is `ready`, its `recipeVersion` equals the
   current recipe's, its stored crop equals the effective crop, its
   blob's storage key ends with the current recipe-fingerprint suffix
   (the key format from `variantObjectKey` binds dimensions, fit,
   quality and version — no schema change), and the physical object
   still exists in storage (a vanished object regenerates, matching
   the existing self-healing behavior). Soundness rests on a verified
   invariant: a media asset's `originalBlob` is immutable — the
   collection's update access preserves it
   (`preserveRecordRelationshipsAccess`, `src/collections/
Publishing.ts`) — so an asset's source bytes can never change
   under its renditions.
2. **Force is plumbed end to end** (`variants.ts`, `media/tasks.ts`).
   The operator regenerate paths (variants route, crop/focal update)
   queue with `force: true`, but the flag died at the queue boundary:
   the job input never carried it and `processAssetVariants`'
   `options.force` was never read by any caller. Without this fix,
   the new dedupe would have silently turned explicit regeneration
   into a no-op. `queueAssetVariantGeneration` now queues
   `force: Boolean(input.force)`, the `media-variant-generate` task
   declares the `force` checkbox in its input schema, the handler
   passes it through, and forced runs always re-encode (proven in
   tests). Payload's generated task types should be regenerated
   (`payload generate:types`) at the next types refresh; nothing in
   the release gauntlet diffs them.
3. **Decoded-pixel and encode-time bounds on the variant pipeline**
   (`media/storage.ts`, `media/variants.ts`). The 50 MP policy existed
   only as a post-metadata check in `extractSafeMediaMetadata`;
   `generateVariantBytes` decoded with no `limitInputPixels` at all
   (Sharp's ~268 MP default was the only ceiling) and no time bound.
   `MAX_IMAGE_PIXELS = 50_000_000` now lives in `media/storage.ts` as
   the lane's shared policy constant, the extract check uses it, and
   the variant pipeline is created with
   `limitInputPixels: MAX_IMAGE_PIXELS` plus
   `.timeout({ seconds: 120 })` (worst measured single encode ~57 s
   on a contended host; the stale-claim threshold is 15 min).
   A 64 MP image is now refused before decode (test-proven).
4. **One less full decode per encode** (`variants.ts`).
   `generateVariantBytes` re-ran `sharp(output).metadata()` on every
   output just to read dimensions back; it now uses
   `toBuffer({ resolveWithObject: true })` and the encode's own
   `info`. (No cold-run speedup is claimed — see BENCH.md's
   contention note.)
5. **Orphan-object cleanup** (`variants.ts`). When blob-record
   creation failed and no dedupe winner existed, the just-written
   variant object was stranded — garbage collection only walks blob
   rows, so it could never be reclaimed. The failure path now
   removes the object it wrote before rethrowing (the upload path
   already did the equivalent).
6. **ffprobe in the video processor is bounded** (`media/video.ts`).
   `LocalFfmpegVideoProcessor.probe()` spawned ffprobe with no
   timeout, no abort signal and unbounded stdout accumulation — one
   malformed file could hold a media worker indefinitely, in a file
   whose transcode path (`command()`) already had all three bounds.
   Probe now has a SIGKILL timeout (default 30 s,
   `VIDEO_PROBE_TIMEOUT_MS`), threads the caller's `AbortSignal`
   from `process()`, caps stdout at 1 MB and bounds stderr like
   `command()`. Output is unchanged (bench video checksums are
   byte-identical before/after). A hung-probe test proves the kill.
7. **Audio-health spawns are bounded**
   (`podcast-studio/intelligence/audio-health.ts`). The same defect
   class: `probeShape` (ffprobe, no timeout, unbounded stdout) and
   `decodePcm` (ffmpeg, no timeout). Both now carry SIGKILL timeouts
   (30 s / 120 s) with module-typed timeout errors, and the probe's
   stdout is capped. Callers (room check, cleanup, render) already
   treat health measurement as best-effort (`.catch(() => null)`),
   so a timeout degrades exactly like a decode failure did.
8. **Interactive Sharp sites get the pixel bound**
   (`creator-studio/studio-upload.ts`, `creator-studio/
submissions.ts`, `graphics/render.ts`). Two option-less
   `sharp(...).metadata()` calls in upload/submission request paths
   and the in-request graphics render encode now pass
   `limitInputPixels: MAX_IMAGE_PIXELS`; the graphics render also
   gains `.timeout({ seconds: 30 })`. (`submission-source.ts:107`
   was deliberately left alone: its input is a page image already
   bounded to 1.44 MP by the decode on the line above it.)
9. **libvips thread bound at media-task registration**
   (`media/tasks.ts`). `sharp.concurrency()` is set once from
   `MEDIA_SHARP_THREADS` (default 2) where the media tasks are
   registered, so parallel per-asset jobs cannot each grow a
   host-sized libvips thread pool on larger machines. (On this rig
   libvips already defaults to 1.)
10. **Privileged-call baseline accepted surgically**
    (`docs/rc4/privileged-call-baseline.json`, 605 → 606 entries):
    tasks.ts +1 processEnv entry (MEDIA_SHARP_THREADS), variants.ts
    overrideAccess 18 → 20 (the dedupe find + findByID), video.ts
    processEnv 2 → 3 (VIDEO_PROBE_TIMEOUT_MS) — each with a PERF-10
    justification note in the file's existing style. The ratchet
    passes.

## Profile-specific limits (documented, per the plan's acceptance)

- Images: max decoded input 50 MP (`MAX_IMAGE_PIXELS`); variant
  encode wall clock 120 s each; full catalog = 7 recipes / 20
  renditions per asset.
- Video (local recipe `web-video-v1` v2): max input 250 MB, max
  duration 15 min (unchanged); transcode timeouts 20 min per output
  (unchanged); ffprobe 30 s (`VIDEO_PROBE_TIMEOUT_MS`); ffmpeg
  threads `VIDEO_FFMPEG_THREADS` (default 1, unchanged).
- Audio health: probe 30 s, PCM decode 120 s.
- Sharp: `MEDIA_SHARP_THREADS` (default 2) libvips threads per
  operation in processes registering the media tasks.
- All budgets in the adopted plan remain PROVISIONAL/unratified;
  nothing here claims a budget PASS.

## Verification

- New unit suite `tests/unit/perf10-media-bounds.test.ts` (3 tests):
  64 MP refusal; dedupe reuse + force + crop-change + missing-object
  self-heal; hung ffprobe killed at the timeout. PASS.
- Bench (see BENCH.md): repeat full-catalog run 294.6 s → 0.8 s on
  the pinned fixture; cold output bytes identical (6,775,364);
  video outputs byte-identical.
- Integration (real Payload + PostgreSQL acceptance DB):
  `med-03-variants` PASS (includes crop regeneration through the
  real stack — the dedupe does not block legitimate regeneration),
  `media-acceptance` PASS, `hard07-media-render-recovery` PASS.
- Gauntlet on the final tree: format / lint / typecheck / full unit
  / ratchets — see the lane progress log for the final numbers.
- NOT RUN locally: production build and the browser gate (this rig
  OOMs production builds; CI is the arbiter), per the standing
  PERF/HARD lane pattern.

## Filed forward

- **F10-1 — Recipe `priority` is still decorative.** Recipes declare
  `priority: 'eager' | 'lazy'` (`variant-contracts.ts`) but nothing
  reads it: an upload queues all 20 renditions at once. Splitting
  eager (hero/og) from lazy generation changes queueing semantics
  and the asset readiness contract — a product decision, not a
  silent perf fix. The dedupe landed here removes the retry cost
  that made this urgent.
- **F10-2 — Whole-buffer media pipeline.** Originals and outputs
  move as in-memory buffers (`storage.get` → Sharp → `toBuffer` →
  `storage.put`); a file-backed variant path (`sharp(path).toFile`
  - `putFile`) is the remaining structural memory win, best taken
    with PERF-12's envelope measurements.
- **F10-3 — Encoder settings are not in any dedupe key.** The
  recipe fingerprint covers key/version/dimensions/fit/quality but
  not encoder effort/mozjpeg flags or the Sharp/libvips version;
  changing those in code without a recipe version bump will not
  invalidate existing renditions (the same exposure the previous
  blob-checksum dedupe had). Convention going forward: encoder
  changes bump the recipe version.
- **F10-4 — Graphics render canvas dimensions are recipe-trusted.**
  The in-request render now bounds input pixels and time, but the
  output canvas (`recipe.canvas`, default 1080×1080) has no stated
  cap; a stored recipe requesting an extreme canvas would allocate
  accordingly. Needs a product cap decision in the graphics module.
- **F10-5 — No AV scanning contract in the media lane** (audit
  finding, unchanged): ingest is magic-byte sniffing + allow-lists +
  SVG refusal; the only scanner hook is Creator Studio's opt-in
  `CREATOR_UPLOAD_SCANNER`. Whether the main lane adopts the same
  hook is a security-posture decision for HARD, not a perf change.
- **F10-6 — fulfillment-mapping decode-proof cost.** The POD artwork
  check decodes a full image to raw pixels and discards them
  (intentional decode proof); a bounded thumbnail decode would
  prove the same at a fraction of the memory. Commerce-owned
  contract; noted, untouched.
- **F10-7 — PERF-09 items:** reviewed; the adopted plan assigns none
  of PERF-09's filed-forward items to PERF-10 (all are UI/CSS or
  UX-owned), and the dark-scheme owner-token question is an unruled
  owner decision — untouched, as instructed.
- Subprocess peak RSS/CPU per job family was not instrumented in
  this lane (no existing telemetry seam); PERF-12 owns the
  appliance-level resource proof.
