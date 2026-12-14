# Verified edit-copy source ranges (isolated proof)

**Tested with synthetic private bytes, not wired to the editor or worker.**
Baseline Video Studio draft: `2ced964103c5fb97e259b2e833cb429c852c5633`.
No production files, job limits, migrations or public routes changed.

## Reproduce

```sh
node --import tsx --test tests/video-project/prototypes/verified-media-*.test.mjs
dir="$(mktemp -d)"
python3 tests/video-project/prototypes/long-cfr-source-window.py "$dir"
RENEGADE_AVC_RANGE_FIXTURE="$dir/66s-cfr-avc.mp4" \
  node --import tsx --test tests/video-project/prototypes/verified-media-*.test.mjs
```

The optional second run uses the real 66-second AVC fixture and system
FFmpeg/FFprobe. The first run uses synthetic bytes and performs no external
network requests. The S3 test uses Renegade's actual adapter against a local
HTTP fixture; it does not attest an external provider or signature verification.

## Evidence and limits

- Admission does a single streaming exact-size SHA-256 verification against
  the supplied trusted source checksum and records hashes for fixed 256 KiB
  chunks. It binds them to the source/version pin, size, profile and packet-map
  digest using an HMAC under a test-only key. Bounds are 64 MiB per synthetic
  master, 120 ranges and 8 MiB each for authenticated reads and returned data.
  These are proof parameters, not product defaults.
- Reads plan and coalesce adjacent chunks before opening storage. Repeated
  spans reuse the verified bytes within a request, not across requests. The
  12 MiB disk fixture did one full admission, then a revisited range fetched
  exactly one chunk. The real local and loopback S3 adapter calls produced
  exact inclusive ranges. The optional real AVC run matched all 60 packet byte
  ranges near EOF against a direct read, using one aligned range below 5% of
  the original. The preceding frame-oracle experiment verifies decoded visual
  frames independently of this reader.
- Invalid receipts, source pin/size/profile/index changes, wrong key, same-size
  replacement touching the requested chunks, missing/truncated/oversized
  responses, failed reads and out-of-budget ranges returned no result. An
  aborted stalled stream was canceled; an adapter returning a stream after
  an abort had its late stream discarded. The 206 wrong-body and 200 no-range
  loopback cases both failed.
- Untouched chunks can change without this reader detecting the difference.
  It attests the bytes that are actually used to the saved version, not the
  current full object. Keep current original-based full export verification.

## Gate before merging production integration

The prototype takes a trusted pin and packet-map digest, not user-supplied
offsets or keys. Integration must produce both from the same verified source
snapshot, validate the index before use, recheck actor/site/project/revision and
saved clip/window at admission and after slow I/O, and commit the bounded
private result only under a still-current claim. The existing
`mediaStorage.open` adapter has no abort signal parameter; for remote use,
prove transport-level cancellation rather than assuming caller-side discard
stops a stalled fetch. Keep fail-closed full verification for export and a
separate exact capability from basic playback. No mounted editor, real job
authorization, live provider, mixed frame rate, two-hour or final workflow
proof is implied.
