# Video Studio: private edit-copy experiment

**Tested in isolation.** A synthetic, silent 3840×2160 BT.709 H.264 original, 270 frames at exact 30 fps, with B-frame reordering and 60-frame GOPs. This exceeds both the current 240-frame Studio preview input and its 4 MiB encoded size cap. An independent nine-bit picture marker identifies each of its 270 frames.

```sh
# From an installed repository. FFmpeg needs libx264; set FFMPEG / FFPROBE as needed.
CHROME=/path/to/chromium node --import tsx tests/video-project/prototypes/edit-proxy-window.mjs
```

The harness generates a **60-frame edit copy**, not a proxy for the full source. It reads source frames 196–255, scales to 640×360, and encodes ten closed, independently decodable six-frame windows. It validates exact timestamps and the decoded markers, not just encoder options. Chromium then fetches that one copy, pins its bytes to SHA-256, rejects a corrupted or missing copy, and independently seeks across the proxy's ten windows. A separate timestamp-driven FFmpeg export reads the **original**, never the copy, and is decoded at original 3840×2160 resolution for reference. The master digest is unchanged after both operations.

## Local result

| Measurement                         | Observed                                               |
| ----------------------------------- | ------------------------------------------------------ |
| Nine-second 4K long-GOP source      | 67,135,885 bytes; 5 sync packets                       |
| Two-second 360p edit copy           | 99,076 bytes; 10 verified closed IDR windows           |
| Independent source identities       | All 270 in original, all 60 in edit copy and 4K export |
| Chromium random seeks               | 68 of 68 exact; p95 8.4 ms after download              |
| Browser frames retained per request | At most 6; each explicitly closed                      |
| Edit-copy generation                | 1.81 s                                                 |
| 4K two-second export                | 2.31 s; 17,148,276 bytes                               |

FFmpeg 7.1.6 and headless Chromium 158 on one cloud computer. These are not real device, transfer, process RSS, GPU memory, or whole-project latency results. In particular, the prototype re-decodes a short window on each seek to expose that cost; it does not prove continuous 4K preview or performance on low-resource hosting.

## Proposed integration boundary

- Keep the full-resolution original as the canonical project dependency and as the default render input. The schema's optional `proxyAssetId` is for editing only; native `video-checkpoint.ts` currently rejects it and needs a server-owned resolver, not caller-supplied proxy metadata.
- Reuse the private asset and blob lifecycle where appropriate. `media-variants` already records asset/blob/site and recipe version; verify a private, owner-bound delivery path before reusing it. Publish a ready-only receipt keyed by site, original identity and digest, versioned profile, exact source interval/timebase, and derivative digest. Do not expose native source IDs, source locations, or editing derivatives on public rendition routes.
- Next qualified slice: one bounded worker-produced private window, repeat requests deduplicated, confined temp storage and quotas, tampered/missing/stale sources refuse or regenerate, worker output remains tied to original bytes. Verify the normal editor opens and scrubs the window without raising the existing browser cap. Retain an explicit unsupported state. Use the existing exact VFR conform only after qualifying the separate mapped case; never treat this CFR sample as smartphone VFR proof.
- The [FFmpeg libx264 reference](https://ffmpeg.org/ffmpeg-codecs.html) describes GOP and encoder configuration. The [W3C WebCodecs specification](https://www.w3.org/TR/webcodecs/) describes frame retention and release. The production safety and performance limits above require actual measurement; they do not follow from the libraries alone.

**Unverified:** production integration, private routes or shared storage, process/decoder memory, cancellation under load, original re-linking across installations, hardware acceleration, unnormalized camera color or VFR, non-AVC masters, audio, longer sequences and startup/quality thresholds, and the full commissioned workflow.
