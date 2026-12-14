# Longer edit-copy window compiler

**Worker boundary only. Not connected to a job, a route, or the editor.**
Existing short-copy and original export behavior is unchanged.

`src/modules/creator-studio/video-project/long-edit-proxy-window.ts` accepts a
server-probed AVC packet map for a narrow exact 30 fps source. It verifies
presentation coverage and a fixed decode clock, retains decode order, limits
work to the closed groups required by the cut, accepts bytes only through a
trusted verified reader, and checks the selected groups start on actual IDR
pictures. It packs bounded Annex B input for a fixed worker encode and returns
the relative trim coordinates. It neither accepts HTTP input nor grants access
to any asset. The 2,160-frame, 64 MiB master cap, 60-frame output cap and
120-packet and 8 MiB window caps apply only to this separate compiler.

## Reproduce

```sh
dir="$(mktemp -d)"
python3 tests/video-project/prototypes/long-cfr-source-window.py "$dir"
node --import tsx tests/video-project/long-edit-proxy-window.mts "$dir/66s-cfr-avc.mp4"
```

The paired probe and compiler fixture checks actual Renegade local storage,
admission-time SHA-256, the separate attested-range proof implementation, and
independent visual frame IDs after a real 360p FFmpeg encode and decode.
The fixture also refuses unsupported decode-clock steps, frame references
crossing picture groups, overlapping packet offsets, false key flags and a
touched byte changed in storage after the receipt. The original synthetic
file is compared byte-for-byte at the end. On FFmpeg 7.1.6, all 157 visual
frame IDs matched across four windows; each decoded 60 or 120 source frames,
read 1,080,691–2,129,267 authenticated source bytes after admission and
produced a 61,725–128,815-byte 360p MP4.

Next: production source qualification (dimensions, format and color metadata),
same-snapshot private indexing and authenticated receipt persistence, then the
existing job/revision/actor checks and exact mounted preview. Browser playback,
remote storage, long sources with audio, VFR editing, access/revision behavior
on this new path and the final creator workflow remain unverified. No output
from the longer-source test is retained in private application storage.
