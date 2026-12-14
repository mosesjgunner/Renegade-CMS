# Longer source: bounded frame-exact AVC window (isolated proof)

**Tested, not shipped in the editor.** Baseline: draft Video Studio SHA
`9edd0c07c9b6290ddbc0b1d1ead2492c3416caf0`. No production files changed.
The current Studio worker still materializes and hashes the full pinned original
(`src/modules/creator-studio/media-edit-sources.ts`), and its existing
`edit-proxy-worker.ts` caps are unchanged.

## Reproduce

From the repository root on Linux, with Python 3.11+, FFmpeg/FFprobe with
libx264, and no application credentials:

```sh
python3 tests/video-project/prototypes/long-cfr-source-window.py "$(mktemp -d)"
```

The harness generates silent 1280×720 AVC MP4 footage: 66 seconds, 30 fps,
33 closed GOPs, a visual 12-bit frame ID painted into each of 1,980 frames,
and real B-frame reorder. The tested source was 33,062,259 bytes. One FFprobe
packet index combined with actual IDR checks identifies which bytes to read.
Each request admits a maximum of two GOPs and 8 MiB of video packet ranges.
Only the selected packets are read with `pread`, in decode order. Results
are matched against frame IDs from a separate sequential decode of the MP4
and independently against the generated visual ID sequence. This comparison
uses FFmpeg on both paths; it is independent of the window extractor and not
a second codec implementation.

## Local result

- 139/139 requested frames matched across six windows at the beginning,
  middle and end, including GOP-boundary crossings; one window ended at EOF.
- 982,711–1,998,232 video payload bytes read per request, at most 6.05% of
  the fixture. These are logical packet bytes requested after indexing,
  not total filesystem I/O, readahead, or bytes consumed by FFprobe.
- On the Dot's Linux proof host (FFmpeg 7.1.6), one measured run showed
  170.0–325.2 ms per window, including FFmpeg process startup; median
  256.85 ms. The per-child sampled high-water RSS was 52,248–53,776 KiB.
  This excludes parent Python, page cache and indexing, and is not a
  browser responsiveness or hosting-budget result.
- FFprobe returned 319,731 bytes of JSON in 113.6 ms; sampled child
  high-water RSS was 37,120 KiB. The sequential oracle took 3,779.3 ms.
- A real decoder was terminated after emitting a frame, without publishing
  an output. Reopening the original reproduced the selected window, and
  the file's SHA-256 remained unchanged. A separately encoded dropped-frame
  variable-rate fixture was rejected by the constant-rate clock check.

## Next gate

**Proposed:** One bounded indexing pass for the already authorized private
source version; attest a compact index and bounded chunk digests to the
exact master pin. Verify only the touched chunks before using their bytes.
Ranges must not be accepted solely on an unversioned path, size or ETag.
An app leg must prove stale revision, source replacement, backing-storage
errors, and cancellation without changing the existing short path or
original-based export. Use real PostgreSQL/worker/Chromium and a separate
non-owner denial test. Do not expose packet ranges to unauthenticated
requesters or widen global caps on this result.

**Not verified:** mounted editor, authorized or concurrent job behavior,
private storage range cost, long A/V synchronization, variable-rate
editing, codecs other than this AVC fixture, 4K long media, mobile,
two-hour sources or the final creator workflow.
