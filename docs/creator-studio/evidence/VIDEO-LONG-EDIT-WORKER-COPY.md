# Private editing copy from a longer owned source

The local worker can now render a bounded, private editing copy from a signed
longer-source receipt. The preview is not an original-quality export. Its first
editor integration is described below.

The existing short MOV and the new verified AVC fragment use the same
fixed 640×360 encoder, six-frame closed-IDR structure, byte budget, bitstream
checks and frame-index validator. The longer input is an internal Annex B
fragment assembled from authenticated source ranges, never a caller-supplied
file path, FFmpeg flag, or packet map. One execution lock covers the selected
range read, encode and final owned-original recheck; the output is returned
only after those checks. Scratch input and output are removed either way.

## Proof

Use a disposable loopback PostgreSQL release-acceptance database, local
media storage, fresh migrations, and the optional `VIDEO_LONG_PROXY_FIXTURE`
in `tests/video-project/edit-proxy-worker.mts`. Generate the synthetic
66-second fixture with `tests/video-project/prototypes/long-cfr-source-window.py`.

The fixture enters Media Studio through its ordinary private upload path,
creates a worker receipt, and independently decodes the rendered window
`[1919,1979)` to compare 60 visual frame IDs. It checks ten closed-IDR groups,
the actual output checksum, the same index accepted by the existing browser
scrubber, owner denial, same-length original corruption, and scratch cleanup.
The same fixture runs the short copy, route, and original-backed short export
regressions.

### Reusing the source verification

The worker keeps an authenticated packet map in a private PostgreSQL table
for 24 hours, with no sliding expiry, a 256 KiB body limit, and hard limits of
four sources per owner/site and 64 total. The cache is keyed by owner, site,
asset and exact source version. Existing maintenance removes expired rows.
A bad seal or a new source version does not authorize an old map.

In the local PostgreSQL acceptance script, a warm qualification succeeded
with the source file temporarily absent, proving it did not read the full file
again. The same retained map prepared a second window, without extending its
expiry. The test refused a foreign owner, rebuilt an invalid seal, and removed
and rebuilt an expired row. The worker still rejected changed bytes in the
range it actually read. This is a private worker proof, not an editor,
production load, remote storage, or original-quality long-export proof.

### Trying the longer-source editor path

In a blank 30 fps timeline, select an owned MP4, check **Longer footage**, enter a range of one to 60 frames, and choose **Check and add
cut**. The first request queues the private editing copy. Once the worker
finishes, the same action adds the verified range to the still-current saved
revision. Reopen the timeline and choose **Open editing copy → Scrub by frame**.
The project keeps its original media reference, not the preview object.

This first mounted path is local-storage only: silent 720p H.264 MP4 with a
constant 30 fps, supported SDR metadata and a compatible keyframe structure,
up to 72 seconds and 64 MiB subject to the installation's upload cap. For one two-second-or-shorter cut on a matching 720p timeline, the existing
export worker can verify and render the pinned original independently of the
editing copy. It checks output dimensions, frame count, exact duration and SDR
color tags. Long-audio playback and wider timeline exports remain out of scope
for this slice. Short preview and export still use their existing profile. Run the acceptance script above with `VIDEO_EDIT_PROXY_BROWSER=1`
and a local Next.js server to test the visible frame pixels in Chromium.

**Isolated audio clock proof, not enabled in the editor:** run
`python tests/video-project/prototypes/long-av-cut-clock.py /path/to/66s-cfr-avc.mp4`
with the same synthetic fixture. A near-end FFmpeg cut compared every video
frame and placed two AAC sound markers within one 4 ms measurement bin of the
intended frame boundaries. The decoded output reported a zero start and an
exact 96,000-sample, two-second audio stream. This does not exercise private
ingest, browser playback or application-level audio export.
