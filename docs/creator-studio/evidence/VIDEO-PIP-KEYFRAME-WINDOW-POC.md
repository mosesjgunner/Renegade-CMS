# Video Studio: bounded picture-in-picture decode windows

**Tested in isolation, not an integrated Studio feature.** Two synthetic, private-by-construction local sources: 96 frames each, 30 fps CFR, silent H.264/AVC with B-frame reordering, BT.709 SDR. Base: 1280×720. Inset: 240×144 scaled to 120×72, source frames 3–74 on timeline frames 11–82. Every source frame carries an independent seven-bit picture marker. No external assets, services, or data.

```sh
# From an installed repository; CHROME is optional if Playwright's bundled browser is installed.
# FFmpeg must have libx264, and ffprobe must be on PATH (or set FFMPEG / FFPROBE).
CHROME=/path/to/chromium node --import tsx tests/video-project/prototypes/keyframe-window.mjs
npm exec vitest run tests/unit/video-project-picture-in-picture-window.test.ts
```

The harness uses the existing exact CFR packet-index reader. It groups packets in decode order, verifies actual IDR bytes at every window boundary (not just container flags), and proves each group covers its own contiguous presentation interval. Chromium fetches and verifies each complete encoded file against its size and SHA-256. It decodes and retains up to one six-frame window per source. Both required pictures are checked before painting. A separate FFmpeg composition produces the RGB reference.

## Result

On headless Chromium 158, all 96 frame identities matched, including 72 overlap frames. All 4,608 sampled RGB channel comparisons matched the FFmpeg render within the threshold of 14 (largest difference 7 per channel). Sequential clock-paced playback painted every frame exactly as the independent seeks did. Both sources retained at most 12 frame handles combined, charged at 26,806,272 bytes (25.6 MiB) including pessimistic alignment and four bytes per pixel. One decoder ran at a time, with at most six queued packets. All retained frame handles and active decoders were released at stop. Encoded inputs were 14,058 and 8,975 bytes; whole-source decoded-frame charging would have been about 409 MiB.

The negative controls identified 15 sync-marked non-IDR packets in a separately encoded open-GOP fixture. A canceled in-flight decode and delayed fetch did not paint; an unavailable inset did not paint a partial picture; denied or changed source bytes were refused. The focused unit tests also reject cross-window presentation timestamps, duplicate/missing coverage, oversize groups, and inconsistent grouped AVC slices.

## Implications and limits

- In the recorded run, mixed random/serial seek p95 was 24.2 ms; sequential playback presentation lag p95 was 49.6 ms and maximum 78.5 ms. These are host-sensitive fixture measurements, not production targets. Decode on demand without prefetch did not prove uninterrupted 30 fps; measure playback with bounded prefetch before claiming smoothness.
- The byte figure is retained-frame accounting, **not** measured browser RSS, JS heap, GPU allocations, compositor buffers, or decoder-internal surfaces. Encoded files are read in full, not streamed by window.
- This isolated result does not cover long-GOP cameras, phone VFR, longer or larger encoded sources, real-world performance, sound, proxy/master relinking, multitrack, other browsers, or the two-hour creator journey.

## Guarded Studio integration

**Tested in the signed-in app.** The existing whole-source path is unchanged when the pair fits the original decoded-frame budget. Otherwise authenticated preflight checks both privately owned, checksum-pinned saved assets for contiguous IDR windows; the browser independently checks both fetched sources and their combined window budget before painting. Sources still have a 4 MiB byte cap and 240-frame cap each. On seek only the newest request may paint. Canceling an in-flight request drains its decoder before another window is allocated. The browser draws a complete pair only after both required frames are available.

The focused PostgreSQL/Chromium runner `tests/video-project/picture-in-picture-author.mts` (with `PIP_WINDOW=1`, the standard isolated release acceptance database and a local app server) created two privately uploaded 240-frame short-GOP clips through normal authoring. The visible 1280×720 editor matched both sampled pixels in all 240 frames of the actual worker export, verified playback across windows, paused and handled rapid reversing seeks, refused an unavailable inset without painting a partial scene, and verified untouched source bytes after remove. This establishes the eight-second 720p profile only, not continuous-playback performance for longer footage.

**Proposed next:** use controlled, locally generated proxies for long-GOP or large originals. Prove the frame mapping and original-source export before changing the existing input limits.
