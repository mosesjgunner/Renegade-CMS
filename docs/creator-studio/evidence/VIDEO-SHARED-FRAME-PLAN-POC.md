# Shared FramePlan prototype

## Tested

- The pure plan returns ordered moving layers and per-lane 48 kHz source and timeline windows. Four unit cases cover cuts, gaps, overlap and source range rejection, plus adjacent 30000/1001 boundaries.
- The existing two-layer picture fixture uses the plan as an independent frame-identity oracle, not as the production compositor. Chromium and FFmpeg matched source-frame barcodes. Both stack orders and AVC decode-order variants passed. Each variant checked 48 stack frames and 2,448 RGB channels; maximum channel difference was 9 for no B-frames and 8 with B-frames.
- A separate fixture saves a canonical v2 project to a temporary JSON file and reopens it through the project reader. Chromium OfflineAudioContext and an independent FFmpeg filter graph consume the reopened plan's two overlapping sound windows. All 38,400 samples in each output exactly match an independently calculated reference, including cut boundaries and the trailing silent gap.

- The same fixture splits a linked picture and dialogue pair at frame 10, reopens the saved cut, replays the same operation from a journal, and checks that undo restores the exact original SHA-256. It refuses partial selections, locked tracks, clip ID collisions, invalid boundaries, and stale undo. The split and reopened audio windows are fed to both engines; all 38,400 samples still match the unsplit reference.

- The audio fixture now exercises the reusable canonical project projection instead of fixture-owned timeline math. The compiler requires caller-verified original-source descriptors and refuses missing or truncated source evidence, unsupported muting and clip transforms. The fixture uses a 30 fps unit-speed sequence and separate mono 48 kHz sound lanes.

## Integrated silent picture timing

The existing authenticated picture-in-picture browser window seeker and painter now select source frames through the shared clock. Its FFmpeg worker uses the matching trim and overlay spans. The local PostgreSQL-backed `tests/video-project/picture-in-picture.mts` journey saved and reopened a real two-source Studio project, verified all 24 preview frames against the downloaded MP4, exercised the live layer changes, and preserved the private-source, stale-project and malformed-transform checks. The fixture is silent; this does not introduce multitrack sound to Studio.

## One saved soundtrack in the worker export

An export-only variant accepts a bounded third lane with one mono 48 kHz PCM WAV clip. Studio lets the owner export the saved timeline while explicitly saying the in-editor mix is not available. The actual worker reads the pinned originals and derives the audio trim and offset from the shared sample clock. The optional `VIDEO_PIP_SOUNDTRACK=1` mounted test saved and reopened the three-lane fixture, clicked Export in Chromium, downloaded the MP4, decoded both streams, and confirmed the picture was unchanged and the trimmed cue landed between the expected silent spans. The silent preview and export test passes in the same run. The follow-up uses Studio’s Add soundtrack form on an existing two-picture timeline. It verifies the fit and revision checks, reloads the saved track, undoes to the original picture tracks, redoes the soundtrack, and exports the restored edit. In-editor sound remains explicitly labeled unavailable.

## Reproduce

Requires the repository dependencies, FFmpeg/FFprobe and Chromium. Set CHROME to a Chromium executable when using a custom Chromium installation.

```sh
node node_modules/vitest/vitest.mjs run tests/unit/video-project-shared-frame-plan.test.ts
B_FRAMES=0 node --import tsx tests/video-project/prototypes/simultaneous-layers.mjs
B_FRAMES=1 node --import tsx tests/video-project/prototypes/simultaneous-layers.mjs
node --import tsx tests/video-project/prototypes/shared-frame-plan-roundtrip.mjs
```

## Not verified

The canonical sound projection has no production caller, and does not check asset rights or probe originals. The picture preview is still silent. In-editor playback with sound, multiple sound lanes in a native export, persisted Studio linked undo, ripple edits, fractional-rate audio resampling policy, and full legacy recipe journey parity are still unverified.
