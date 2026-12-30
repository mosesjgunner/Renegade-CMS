# MED-05 video processing

Renegade stores uploaded MP4 originals through the MED-01 resumable path. Original object keys stay private. A `video-assets` record is the processing identity; canonical `videos` remain connected to shared content, revisions, scheduling, rights, canonical URL, and existing distribution/SEO seams.

## Local small-video profile

Start it with `docker compose -f compose.production.yaml --profile media-heavy up -d media-heavy`. This image alone contains FFmpeg. Start at one job, one FFmpeg thread, 2 CPUs, 2 GiB RAM, and temporary plus durable disk around four times the source size. The local envelope is MP4 up to 250 MiB and 15 minutes. Use an external provider above it.

Recipe `web-video-v1` (version 3) creates an H.264/AAC fast-start MP4 capped at 1280 pixels wide, a single-rendition VOD HLS playlist and segments, JPEG poster, and 4x3 contact sheet. Checksums, duration, dimensions, codecs, recipe version, and processor identity are recorded. This is an honest playable baseline, not a multi-bitrate ladder.

## CARP-03 streamcopy delivery (opt-in)

With `CARP_VIDEO_STREAMCOPY=on` (default off; off is byte-for-byte the legacy encode path), the local processor first classifies the probed source against the versioned delivery profiles in `src/modules/media/video-delivery.ts` (`web-delivery-v1`: baseline MP4 profile + HLS source profile). A source whose streams are proven compatible — H.264 within the accepted profiles/levels, yuv420p, SDR, unrotated, constant frame rate with provable monotonic timestamps, keyframes at most ~4s apart, AAC-LC audio within the channel/sample-rate ceilings — is delivered by copy: the original is reused when it is already fast-start, otherwise remuxed with `-c copy`; HLS is packaged with `-c copy` at source resolution. Copying preserves source quality exactly; an encode happens only when the plan requires one, and the reason is disclosed in the delivery receipt (`byte_budget_requires_encode` when a delivery bitrate ceiling forces it — streamcopy preserves source quality by default, encodes only on a delivery budget). When both outputs must encode from a source at or under 1280 wide, HLS packages from the single baseline encode instead of encoding twice.

Every artifact is verified before the record flips to `ready`: decoded-frame hash (framemd5) equality with the source on copy paths, fast-start layout, A/V sync, per-segment presence/keyframe-start/decodability, and a mid-file seek that must decode to a source frame. A failed verification fails the job; unverified outputs are never published. The full receipt — plan, per-artifact verification, actual stream-encode count, FFmpeg/ffprobe versions, and a tenant-scoped CARP-01 fingerprint — is stored on the video-asset record at `metadata.delivery`; reuse (dedupe) requires that fingerprint to match and every stored verification to have passed. Outputs are staged under recipe-versioned storage keys (`r3/…`) and become visible only at the atomic `ready` update.

`VideoProcessor` is the provider seam. An adapter must use private input, return the normalized metadata/output contract, verify checksums, support cancellation, and hide provider storage identifiers. Selecting an unavailable `VIDEO_PROCESSOR` fails explicitly. Renegade never claims automatic transcription unless a provider actually creates a transcript revision.

## Operations and recovery

Payload retries four times with exponential backoff. The heavy queue has global concurrency one. Progress and heartbeat persist; cancellation is cooperative between stages. Jobs without a heartbeat for 15 minutes are requeued. Failed regeneration keeps `lastGoodOutputs`. Operators may set `cancelRequested`, inspect `failure`, or force regeneration.

Backups include the database and canonical media volume; staging and FFmpeg temp files are disposable. Restore verifies output checksums. Missing derivatives can be deterministically regenerated from the private original and recipe version. Do not claim recovery until anonymous MP4 range and HLS requests pass.

Caption uploads accept UTF-8 WebVTT only, capped at 5 MiB, with timed-cue and active-markup validation. Records carry language, label, kind, default selection, and optional transcript linkage.
