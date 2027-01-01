# CARP-06 — first end-to-end browser Video Studio export — RESULT

**Verdict: PARTIAL** — the full export path is built, unit-proven end
to end, and packaged with a real-browser proof kit; the workbook gate
(real playable export + server verify/publish in a live app) is not
yet met, for the exact reasons listed under "Not proven".

Base: main `93710d0f` (CARP 00–05B merged). Lane: Agent B.

## What shipped

- `carp/video-export-spec.ts` — qualification + WorkSpec builder over
  the shipped canonical CFR30 frame-plan compiler (the only timeline
  truth). Qualified profile: ≤30 s, ≤1280×720, CFR 30/1, ≤2 picture
  lanes (base + PiP overlay), mono 48 kHz sound. Anything else —
  transitions, captions, VFR, multi-sequence, oversize — refuses with
  a named reason; nothing is silently downgraded. The normalized
  recipe carries `framePlanDigest` (every picture span + audio
  window), so different edits never share a CARP-01 fingerprint.
- `carp/timeline-executor.ts` — the client executor behind the 05B
  seam. Re-compiles the plan and refuses on digest drift before
  encoding. Renders `pictureAt`/`audioBetween` exactly, WebCodecs
  AVC + AAC, backpressured, cancellable, every frame closed. Media
  providers: synthetic (proofs/tests) and HTMLVideoElement (real
  files, bounded sequential seeks within clip windows; audio refused
  explicitly — no demuxer without a dependency adoption).
- `carp/mp4-mux.ts` — dependency-free MP4 muxer for exactly this
  profile (avcC/esds from the encoders, co64 offsets, moov last).
  Exists because package/lockfile adoption is Agent A's lane; see
  the Mediabunny note below.
- `carp/intake-upload.ts` — browser client for the frozen CARP-04
  intake contract v1: server-issued chunk size, `Content-Range` +
  `x-upload-chunk-index`, resume from the received set, 409 treated
  as fatal (never overwrite), finalize is the server's verified word.
- `carp/video-export-run.ts` — orchestration: spec → CARP-01
  decision → route (client / server descriptor for the existing
  guarded `creator-media-export` enqueue / reuse / remux / deferred /
  refused, alternatives untouched). Revision re-checked before
  execution and again before upload. Upload happens only on an
  explicit choice; the local artifact comes first.
- `tests/unit/carp06-video-export.test.ts` — 15 tests: qualification
  and refusals, digest sensitivity to a moved clip, muxer box-tree
  parse-back (stsz/co64 verified against the sample bytes), intake
  upload/resume/409 against a contract mock, orchestration routes,
  and a full client-path run with stubbed WebCodecs
  (spec → encode → mux → intake finalize) asserting a parseable
  ftyp/mdat/moov artifact.
- `tests/carp/proofs/carp06/` — real-browser proof kit (production
  modules bundled; runner verifies the exported MP4 with ffprobe).

## Verified here

- CARP unit suite: 98/98 green (CARP-01…06 test files).
- `tsc --noEmit`: no errors in any CARP-06 file. The only remaining
  errors are the four known ones in `carp/export-plan.ts` and
  `tests/unit/carp05b-export-plan.test.ts` — Harbor's
  `carp05b-contract-align` repair lane; CARP-06 deliberately builds
  against the real contract names (`ResolvedComputePolicy`,
  `Decision`, required-boolean `capabilityHint`) and does not touch
  those files.
- Prettier clean on all CARP-06 files (compiled proof bundle ignored
  per the CARP-05B precedent).
- Proof-kit runner on this VM: exit 3 BLOCKED (no launchable
  Chromium — the standing environment limit), exactly as designed.

## Not proven (gate items still open)

- **Real-browser run of the proof kit** — packaged and ready; needs
  Harbor's rig (or any Chromium) exactly like the 05B proof did.
  Until its receipt exists, no browser claim is made for the
  executor's WebCodecs behaviour.
- **Server verify/publish against the live app** — the intake client
  is contract-tested against a mock and the in-page stub only. The
  real finalize + attach + public playback leg needs the running app
  and database.
- **Real media files** — `VideoElementFrameProvider` is built but
  unproven in a browser; its audio refusal stands until a demuxer
  decision lands.
- **Studio workspace panel** — not in this slice. Wiring the panel
  into `VideoCheckpointWorkspace.tsx` needs server-supplied policy /
  selection context props and source probing against the media
  routes; it is the next task-sized slice (06B), not a hidden gap.
- **Mediabunny** — adoption deferred again, on purpose: it is a
  package/lockfile change (Agent A's lane) and the in-repo muxer +
  video-element provider cover the qualified profile without one.
  The cost of deferring is real and recorded: no in-browser demuxing
  of arbitrary media files, hence no audio extraction from files.
  Bundle measurement from the proof kit: the bundled proof page is
  ~902 KB including the zod document schema chain — that is the
  proof's weight, not a production bundle figure.
