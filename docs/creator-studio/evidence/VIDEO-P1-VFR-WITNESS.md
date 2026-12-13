# Video Studio P1: variable-rate source timing witness

The internal conform derives its map from decoded presentation timestamps on the
checksum-pinned, privately owned MP4, not the nominal or average frame rate. It
requires the final decoded sample duration and declared stream boundary to agree.
The grid uses deliverable 07 §3.3's nearest assignment (tie earlier, collision
keeps the later source). Empty intervals hold the previous image. Output
includes each grid interval whose start precedes the measured exclusive end.
The conform is bounded and does not change the legacy renderer or permit
variable-rate footage in the fixed-rate slip operation.

The PostgreSQL integration in
`tests/integration/video-project-store.integration.test.ts` creates a **separate**
175-frame H.264 witness, passes it through the private upload and saved dependency
path, and uses the production map to drive a test-only FFmpeg 7.0.2 encode. The
source spans exactly 362/30 seconds. The test checks every decoded output
timestamp, 362 output frames, the exclusive end, and the final source picture
in the re-decoded MP4. A changed source checksum and an out-of-bounds range
are rejected. Run with the repository's bundled FFmpeg and a disposable,
migrated PostgreSQL acceptance database.

**Not verified:** TM-CMP-08 on the original 17-S7/F-VFR file
(`prototypes/bench/work/fixture-vfr-10s.mp4`); the original fixture and generation
command were not available for this run. The automated witness is not a
substitute. Persistent conform metadata, Studio export of arbitrary VFR
projects, the full compiler and preview/proxy parity are not covered here.
