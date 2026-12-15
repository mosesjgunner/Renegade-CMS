# Shared FramePlan prototype

## Tested

- The pure plan returns ordered moving layers and per-lane 48 kHz source and timeline windows. Four unit cases cover cuts, gaps, overlap and source range rejection, plus adjacent 30000/1001 boundaries.
- The existing two-layer picture fixture uses the plan as an independent frame-identity oracle, not as the production compositor. Chromium and FFmpeg matched source-frame barcodes. Both stack orders and AVC decode-order variants passed. Each variant checked 48 stack frames and 2,448 RGB channels; maximum channel difference was 9 for no B-frames and 8 with B-frames.
- A separate fixture saves a canonical v2 project to a temporary JSON file and reopens it through the project reader. Chromium OfflineAudioContext and an independent FFmpeg filter graph consume the reopened plan's two overlapping sound windows. All 38,400 samples in each output exactly match an independently calculated reference, including cut boundaries and the trailing silent gap.

- The same fixture splits a linked picture and dialogue pair at frame 10, reopens the saved cut, replays the same operation from a journal, and checks that undo restores the exact original SHA-256. It refuses partial selections, locked tracks, clip ID collisions, invalid boundaries, and stale undo. The split and reopened audio windows are fed to both engines; all 38,400 samples still match the unsplit reference.

- The audio fixture now exercises the reusable canonical project projection instead of fixture-owned timeline math. The compiler requires caller-verified original-source descriptors and refuses missing or truncated source evidence, unsupported muting and clip transforms. The fixture uses a 30 fps unit-speed sequence and separate mono 48 kHz sound lanes.

## Reproduce

Requires the repository dependencies, FFmpeg/FFprobe and Chromium. Set CHROME to a Chromium executable when using a custom Chromium installation.

```sh
node node_modules/vitest/vitest.mjs run tests/unit/video-project-shared-frame-plan.test.ts
B_FRAMES=0 node --import tsx tests/video-project/prototypes/simultaneous-layers.mjs
B_FRAMES=1 node --import tsx tests/video-project/prototypes/simultaneous-layers.mjs
node --import tsx tests/video-project/prototypes/shared-frame-plan-roundtrip.mjs
```

## Not verified

This is not a Studio save/reopen or integrated audio/video export. Picture and sound are separate proofs. The reusable projection is only exercised through the fixture. It does not check asset rights, probe originals, or support arbitrary project features. The existing authenticated PIP path is not yet a consumer. There is no production editor, worker or storage integration, persisted Studio undo, ripple edits, fractional-rate audio resampling policy, or new evidence of legacy recipe parity here.
