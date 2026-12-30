# CARP-03 — General video work-avoidance and compatible streamcopy

**Branch:** `carp-03-streamcopy` off GitHub main `36be021f` (CARP-01 #445 + CARP-02 #447 merged).
**Verdict: BUILT + VERIFIED locally. Not pushed, no PR (delivery is the owner's tap).**

CARP-03 generalizes CARP-00's isolated remux proof into the production video
path: a versioned delivery profile classifies every probed source, compatible
essence is copied or remuxed instead of re-encoded, every delivered artifact
is verified before it can publish, and the whole decision is recorded in a
per-artifact receipt. The path is **opt-in** (`CARP_VIDEO_STREAMCOPY=on`,
default off) — with the flag off the processor is byte-for-byte the legacy
v2 behavior, with the encode disclosed in the receipt.

## What was built

- **`src/modules/media/video-delivery.ts` (new)** — the published delivery
  contract. `VIDEO_DELIVERY_PROFILE_ID = 'web-delivery-v1'`, profile version 1:
  - Baseline MP4 profile (`web-baseline-mp4`): ≤1280 wide, H.264
    (Constrained Baseline/Baseline/Main/High, level ≤ 5.1), yuv420p only,
    HDR transfers/primaries refused, AAC-LC ≤ 2ch at 44.1/48 kHz, video
    ≤ 12 Mbps, audio ≤ 256 kbps, keyframe interval ≤ 4.05 s, fast-start
    required.
  - HLS source profile (`web-hls-source`): source resolution preserved,
    video ≤ 30 Mbps, 4 s segments, independent (keyframe-started) segments
    required, same codec acceptance.
  - Pure `classifyVideoDelivery(facts)` → per-output actions
    (`reuse-original | remux | encode` for the baseline,
    `streamcopy | encode | package-shared-encode` for HLS) with stable
    reason codes (`encrypted_input`, `unknown_video_codec`,
    `unsupported_video_profile`, `hdr_color`, `rotation_present`,
    `timestamps_unprovable`, `variable_frame_rate`, `ambiguous_timestamps`,
    `keyframe_interval_too_long`, `unsupported_audio_*`,
    `width_exceeds_profile`, `byte_budget_requires_encode`,
    `compatible_faststart_original`, `compatible_remux_faststart`,
    `compatible_streamcopy`, `shared_encode_packaging`). Copy is refused
    unless every condition is _proven_ by the bounded probe (below);
    missing proof classifies as encode, never as copy.
  - Shared-encode rule: when both outputs must encode and the source is
    ≤1280 wide, HLS packages from the single baseline encode (1 encode
    call, keyframes forced at the segment grid); above 1280 wide the HLS
    rendition is genuinely distinct and keeps its own encode.
  - Verification helpers: `isFastStartMp4` (box walk, moov before mdat),
    `assessHlsSegments` (presence, index consistency, keyframe start,
    decodability, summed duration vs source), `frameHashesEqual`, and
    `deliveryFingerprint` — the CARP-01 tenant-scoped fingerprint
    (site + source checksum + recipe + delivery profile + engine
    versions) built on `computeWorkFingerprint`.
  - `VideoDeliveryReceipt` (receiptVersion 1): plan, per-artifact
    verification records, actual stream-encode count, byte-budget flag,
    FFmpeg/ffprobe versions, fingerprint.
- **`src/modules/media/video.ts`** — recipe `web-video-v1` bumped to
  **version 3** (caps unchanged: 250 MB / 15 min; v2 commands remain the
  encode fallback inside v3; outputs stage under `r3/` keys; v2 records
  stay readable via `lastGoodOutputs` and simply reprocess once, since
  dedupe keys on recipe version):
  - New bounded detailed probe (`probeDetailedMeasured`): JSON stream
    probe incl. Display Matrix rotation (side data + legacy tag),
    encryption side-data scan, and a packet pass
    (`packet=pts_time,dts_time,flags`, 32 MB cap) that proves keyframe
    intervals, first-PTS, DTS monotonicity, and VFR (>5% of sorted-PTS
    deltas outside [0.7×, 1.4×] median). Packet-pass failure ⇒
    `packetAnalysis: null` ⇒ the classifier refuses all copies.
  - `process()` dispatches: flag on → delivery path; flag off → legacy
    body unchanged, plus a `legacy-encode` receipt (2 encodes,
    verification `not-applicable`) so the disclosure exists in both modes.
  - Delivery path: classify → baseline per plan (reuse source bytes /
    `-c copy -movflags +faststart` remux / v2 CRF23 encode, with
    `-force_key_frames` only when HLS will package from it) → HLS per
    plan (`-c copy` streamcopy with independent segments / `-c copy`
    packaging from the baseline encode / v2 CRF24 encode) → poster and
    contact sheet exactly as v2 → **verify, then return**. FFmpeg
    arguments come only from these fixed in-code command shapes — no
    caller-supplied arguments exist anywhere in the path.
  - `verifyDelivery()`: baseline — decodable, H.264, expected
    (rotation-aware) dimensions, duration ±0.5 s, fast-start byte scan,
    A/V stream-duration sync ±0.15 s; on copy paths additionally
    decoded-frame (framemd5) equality with the source and a mid-file
    seek whose decoded frame must be a source frame. HLS — playlist
    parsed, every segment probed (present, first packet keyframe,
    decodable) and duration-checked; on streamcopy additionally
    playlist framemd5 equality and a seek match. Poster/sheet —
    non-empty + JPEG SOI. **Any failure throws
    `Video delivery verification failed: …`; unverified outputs are
    never returned, hence never published.**
  - `VIDEO_FFMPEG_THREADS` reads consolidated into one `ffmpegThreads()`
    helper (keeps the RC4-14 privileged-call baseline at 3 for this file
    with no baseline edit).
- **`src/modules/media/video-workflow.ts`** — passes the opt-in into the
  processor (`options.streamcopy ?? streamcopyEnabledFromEnv()`), stamps
  the tenant-scoped fingerprint onto the receipt and persists it at
  `metadata.delivery` on the video-asset record (**zero schema change** —
  the existing `metadata` JSON field carries it; no migration, so the
  upgrade-migration sentinel rule is not triggered). Outputs are written
  under versioned keys first and become visible only at the atomic
  `ready` update, which now carries the verified receipt — staged-then-
  atomic publication, as before. Dedupe is fingerprint-aware: a prior
  delivery receipt must match the current fingerprint **and** show every
  artifact `verified` before its outputs may stand in (on top of the
  existing recipe/processor/checksum/physical-presence checks); legacy
  receipts (`not-applicable`, no artifacts) dedupe as before, and
  pre-CARP-03 records without a receipt are unaffected. `force` retains
  its meaning (always reprocesses). The job return gains a compact
  delivery summary (mode, fingerprint, encode calls, verification
  status), following the existing `subprocess` precedent. Rights/owner
  checks are untouched: dedupe and processing still run only on the
  record the caller was authorized for, inside the existing task gate.
- **`docs/operations/video-processing.md`** — v3 + streamcopy section.

## Verdicts per spec item

| Spec item                                                                              | Verdict                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Versioned output profiles                                                              | PASS — `web-delivery-v1` v1, two profiles, in one published module                                                                                                                                                                                                                                                                                                                             |
| Bounded-ffprobe conservative classifier                                                | PASS — proof-carrying probe; unprovable ⇒ encode (unit table + integration matrix)                                                                                                                                                                                                                                                                                                             |
| Compatible original / fast-start remux / HLS streamcopy only when proven               | PASS — 0-encode integration cases verify end to end                                                                                                                                                                                                                                                                                                                                            |
| Reject long/invalid GOP, ambiguous timestamps, unsupported profiles, encrypted/unknown | PASS — reason-coded refusals, unit + integration                                                                                                                                                                                                                                                                                                                                               |
| FFmpeg args from allowlist only                                                        | PASS — fixed command shapes in code; no external arg input                                                                                                                                                                                                                                                                                                                                     |
| Per-artifact verification stored                                                       | PASS — receipt with per-artifact checks persisted at `metadata.delivery`                                                                                                                                                                                                                                                                                                                       |
| Staged-then-atomic-ready publication                                                   | PASS — versioned keys written first, single `ready` flip carries outputs + verified receipt                                                                                                                                                                                                                                                                                                    |
| Reuse requires physical outputs + rights/owner checks + force retains meaning          | PASS — dedupe extended, not weakened; force path untouched                                                                                                                                                                                                                                                                                                                                     |
| Fixture matrix                                                                         | PASS with two mappings (below): conforming 720p, long GOP, 1080p distinct HLS, VFR, rotation, malformed (truncated), no-audio, unsupported audio (AC-3), concurrent replay, cancellation, force (existing PERF-11 suite) — all covered. Missing-segment / stale-blob healing is covered at the assessor level (unit) plus the existing PERF-11 dedupe physical-presence tests, not duplicated. |
| Cold/warm + old-v2 comparison                                                          | PASS — `delivery-receipt.json` (below)                                                                                                                                                                                                                                                                                                                                                         |
| Rollout opt-in                                                                         | PASS — env flag default off; flag off = exact legacy behavior + disclosed receipt                                                                                                                                                                                                                                                                                                              |
| Gate: zero encodes when delivery can reuse all streams                                 | PASS — proven by integration (0) and the measurement receipt (0)                                                                                                                                                                                                                                                                                                                               |
| Gate: no quality loss on copies                                                        | PASS — copies are bit-exact essence; framemd5 equality with the source is verified per artifact, not assumed                                                                                                                                                                                                                                                                                   |

Method mappings, stated honestly:

- **A/V sync** is verified as stream-duration delta (±0.15 s) rather than
  the CARP-00 proof script's decoded-sample counting; sample counting
  does not scale to the 15-minute recipe cap, and the duration delta is
  the check that runs on every delivery.
- **Malformed** is exercised as a truncated MP4 (intact headers, missing
  essence): the delivery path rejects it and publishes nothing. The
  legacy path tolerates the same file exactly as v2 did (pre-existing
  behavior; flag-off parity is deliberate).

## Verification receipts

Environment: system FFmpeg/ffprobe **9.1**; PostgreSQL 16 reinstalled on
this VM (it had been replaced) with the standard disposable databases.

- Fresh migrations: **PASS** (`test:migrations:fresh` — "Fresh migration
  acceptance passed").
- Seed: **PASS** (`db:seed` completed; canonical demo IA ready).
- Upgrade migrations: **PASS** (`test:migrations:upgrade` — "zero data
  loss", rc4-01 → current). No schema change in this pass, so no
  sentinel conversion was required.
- Format: **PASS** (prettier applied to all touched files; diff hunks
  confined to the changed regions).
- Lint: **PASS** (eslint `--max-warnings=0` on all touched files).
- Typecheck: **PASS** — with `NODE_OPTIONS=--max-old-space-size=6144`.
  The stock script OOMs at Node's default ~2 GB heap on this repo on
  this box (V8 heap OOM before any error is reported; 0 TS errors in
  the aborted log). With the raised heap: **0 errors**.
- Unit (new): classifier/verification suite **16/16 PASS**
  (`tests/unit/carp03-video-delivery.test.ts`).
- Unit (full): **6,107 passed / 6,109, 663/665 files** on the full run.
  The 2 failures: (1) RC4-14 ratchet on this pass's extra
  `process.env` read — **fixed** by the `ffmpegThreads()` consolidation
  (ratchet file re-run 5/5 PASS, no baseline edit); (2)
  `comm-06c-digests-and-outbox` 15 s timeout under full-suite load —
  unrelated to this pass; the file passes standalone (13.9 s — it lives
  close to its own timeout). After the threads fix, the affected unit
  files were re-run green (med-05 video, carp03, perf11-bench, rc414:
  22/22 + 5/5); the full suite was not re-run a second time for that
  one-expression extraction — stated plainly rather than implied.
- Integration (new): **12/12 PASS** via the canonical runner
  (`tests/integration/carp03-streamcopy.integration.test.ts`): zero-
  encode conforming delivery with framemd5 + segment + seek proof,
  remux, legacy parity (2 encodes disclosed), long-GOP shared packaging
  (1 encode), 1080p split (baseline 1280 + HLS 1920 copy, 1 encode),
  VFR encode with reason, rotation encoded upright (720×1280, no
  rotation metadata), video-only copy, AC-3 → AAC encode with reason,
  truncated rejection, concurrent replay checksum equality, cancellation.
- Integration (neighbor): `rc318-video-live` **fails identically on
  unmodified main `36be021f`** ("Video recovery did not queue a
  replacement", 1 failed / 1 skipped) — verified by stashing this pass
  and re-running on clean main. Pre-existing, not a CARP-03 regression;
  it is the same suite a sibling CI-fix lane was already probing.
- Release checks (`verify:release:checks`): **NOT RUN to a verdict** —
  the run was killed ~11 minutes in when this VM was replaced (uptime
  reset, `/tmp` wiped); its component checks are the suites above, each
  run individually. Production build: not attempted locally (CI's job;
  OOMs on this box by standing rule).

## Measurement (cold / warm / legacy)

`delivery-receipt.json` in this directory (script:
`scratch/measure.ts`, kept in the local scratch dir per the repo's
gitignore convention, same as CARP-00's proof scripts; 12 s conforming
720p fixture, FFmpeg 9.1):

| Run               | Wall      | Subprocess CPU | Peak RSS | Commands | Stream encodes | Verified |
| ----------------- | --------- | -------------- | -------- | -------- | -------------- | -------- |
| streamcopy cold   | 18,779 ms | 23,100 ms      | 95.5 MB  | 17       | **0**          | yes      |
| streamcopy warm   | 17,445 ms | 22,580 ms      | 95.0 MB  | 17       | **0**          | yes      |
| legacy (flag off) | 19,551 ms | 27,180 ms      | 196.1 MB | 5        | 2              | n/a      |

Read honestly: on a 12-second synthetic clip the end-to-end wall/CPU
win is modest (~15% CPU, ~half the peak RSS) because the spec-required
verification (full decoded-frame hashing of source and outputs,
per-segment probes, seek proofs) costs real work — 17 subprocess
commands against the legacy path's 5. The avoided cost is the encode
itself (CARP-00's isolated proof: ~98.6% lower CPU for copy vs encode),
which grows with duration and bitrate while verification decode stays
the cheaper operation. The receipt discloses all of it, including the
encode count of **0** on both streamcopy runs.

## Handoff to CARP-06 (Agent B)

- **Contract:** `src/modules/media/video-delivery.ts` —
  `VIDEO_DELIVERY_PROFILE_ID`, `VIDEO_DELIVERY_PROFILE_VERSION`, both
  profiles, `classifyVideoDelivery`, `assessHlsSegments`,
  `deliveryFingerprint`, `VideoDeliveryReceipt`. B consumes the
  profiles and the receipt shape; changes go through A (change-request
  rule) — no B files were touched by this pass.
- **Compatible fixture:** the conforming shape is fully specified by
  the classifier and generated in
  `tests/integration/carp03-streamcopy.integration.test.ts`
  (testsrc2 1280×720@30, GOP 60, BT.709, AAC-LC 48 kHz stereo,
  fast-start) — a source with those properties classifies
  `reuse-original` + `streamcopy`.
- **No-second-encode receipt:** `delivery-receipt.json` in this
  directory — streamcopy cold and warm runs both record
  `streamEncodeCalls: 0` with `verificationStatus: verified`.
- **CARP-02 seam:** unchanged and respected — enqueue still goes
  through `queueJobGuarded`; `queue_at_cap` remains
  defer-with-alternatives and `queue_unavailable` retry-later; nothing
  in this pass treats a refusal as an enqueue.

## Honest gaps

- **Real browser player journey: NOT RUN.** No browser harness is
  guaranteed on this box (CARP-05A hit the same wall on Cosmo's side).
  Substitute proof, named as such: every artifact is decoded and
  frame-hash/seek verified with FFmpeg itself before publication, and
  the HLS playlist/segment structure is probe-verified; playback in a
  real player remains for the qualification host at go-live.
- **Release checks:** not run to a verdict (VM replacement mid-run —
  above).
- **Legacy truncation tolerance:** pre-existing v2 behavior, preserved
  deliberately under flag-off parity; the delivery path rejects the
  same input. Closing it belongs to the flag's rollout decision, not
  to a silent behavior change here.
- **Temp-byte / cost budgets for media jobs:** still unmodelled (the
  CARP-02 deferral). This pass gives video jobs real byte facts
  (source size, output bytes, encode counts in the receipt) but does
  not wire them into admission; that is CARP-04/A09 territory.
