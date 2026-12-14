# Video Studio: private editing-copy queue

**Tested locally: PostgreSQL 17, the actual Payload media-heavy task, FFmpeg, and private local storage.**
Browser integration, S3-compatible storage behavior, long-form playback and full studio acceptance
are not verified by this receipt. No public endpoint, UI, export-resolution change or media asset
is introduced.

- `queuePrivateEditProxy` captures the existing owned private master and admits only the exact
  site/member/pin/profile/frame interval. A PostgreSQL advisory transaction lock serializes quotas
  and the unique key. Its job and private receipt commit together; the task input is only the
  receipt UUID. Five concurrent identical calls produced one receipt and one Payload job. A
  database-trigger rejection after queue insertion rolled both writes back.
- The existing media-heavy worker re-authorizes the actor and verifies the original independently
  of admission and again before readiness. A fixed, private storage key is used for retries; neither
  the public rendition index nor the asset library is involved. The caller can read only a scoped,
  unexpired receipt whose private bytes match the recorded bounded size and SHA-256. A suspended
  creator, a foreign owner and a corrupted object were refused.
- Simulated persisted state after a worker interruption: a partial object existed, and the
  PostgreSQL job was still claimed. The copy was invisible until recovery and a real queue drain
  completed. The same key was rewritten, the returned bytes matched the independently checked
  60-frame output, and a repeat request reused the results. This fixture injects the persisted state;
  it does not kill a live worker process. A stale claim is automatically recovered once, under the
  queue and row locks. Payload also bounds individual task retries.
- The earliest guard caps an owner's new daily keys by their export-job and processing allowances
  (with an extra hard ceiling of 12 keys). The installation caps outstanding work at eight and
  new admissions at 120 per 24 hours; 256 retained records bound private objects even when cleanup
  is unavailable. Expired objects are not readable. Cleanup removes the object before the row,
  including abandoned writes, so an interruption cannot lose its cleanup pointer. The test verified
  rejection of a quota-overrun and cleanup of the expired copy, with the stored master unchanged.
- These proxies are disposable. Original storage remains the editor's source of record and the
  default export source. Archive/restore, recover-from-corrupt-copy UX, and global quota tuning
  under a realistic multi-install workload remain unverified.

## Reproduction

Use an isolated PostgreSQL 17 database on loopback with a name ending in
`_release_acceptance`, fresh canonical migrations, `RENEGADE_MODULES=all`,
`STORAGE_DRIVER=local` and nonproduction configuration. Run:

```sh
node --import tsx tests/video-project/edit-proxy-worker.mts
```

The fixture generates its own 4K synthetic media and inspects all 60 frames. See
[the encoder evidence](VIDEO-EDIT-PROXY-WORKER.md) for the profile and source bounds.

## Saved-project HTTP boundary

**Tested locally through the actual GET/POST handlers** in
`src/app/(frontend)/api/creator-studio/media-edits/route.ts` with member sessions,
CSRF, PostgreSQL and the real queue worker. The client selects a clip on the
current saved revision, not a media storage key, proxy ID, or arbitrary source
range. The server derives the checked master and exact half-open trim interval
from the checkpoint. This first path accepts a plain 30 fps CFR video clip with
a short source range, not a composition or retimed clip.

The route fixture created a saved 4K-source timeline and admitted its
`[196,256)` clip through POST. Before the worker ran, status was queued and
the bytes were unavailable. After the worker ran, the owner obtained matching
private MP4 bytes, correct ranges, and a body-less HEAD. Wrong member, signed
out, cross-origin, missing CSRF, ambiguous selectors, extra source metadata,
invalid Range, and old revision were refused. The same queue job was reused.
No UI playback, interactive frame accuracy, 4K upload-to-authoring journey,
or export from the 4K timeline is certified by the handler fixture.

## In-editor playback

**Tested locally in signed-in Chromium** through the real Video Studio page,
Next development server, PostgreSQL task and private media endpoint.
Keyboard navigation opened the panel and prepared the copy. The editor showed
queued without offering a player, then ready after the worker ran. The browser
received a private 206 stream and played the two-second, 640×360 copy. Two
sampled picture positions matched the red and blue source segments over the
known cut. Closing unloaded the player; reopening reused the same copy without
a second preparation. The persisted original bytes remained unchanged.

To include this browser leg, run the same fixture against an isolated running
Next app with `VIDEO_EDIT_PROXY_BROWSER=1`. Both processes must use the same
loopback `APP_URL`, database, Payload secret, and private media directory. A
local font fallback was used in the browser rig; the test did not change or
qualify production fonts. This proof covers playback in the clip monitor, not
frame-exact browser seeking, composition playback, or high-resolution source
authoring. The 4K-source project was created through the authenticated project
API as part of the fixture.

## Author the first high-resolution cut

**Tested in Chromium through the signed-in Studio page.** The fixture created
a blank timeline with the normal controls, selected the owned synthetic 4K
upload, and saved source frames `[196,256)` with the high-resolution cut form.
The save used metadata and packet verification on the pinned original without
encoding a copy. It persisted the actual 3840×2160 original, its checksum and
270-frame duration, and a distinct 60-frame timeline segment. After reloading,
the user could queue and play the lightweight copy using the existing monitor.

The real route refused another account, a stale revision, supplied dimensions,
a range above 60 frames, and an end frame beyond the original. The failed
requests did not advance the revision. The original stayed byte-for-byte
unchanged. This is the bounded first-cut workflow for short, silent 30 fps
sources, not full 4K authoring, a native 4K export profile, or a long-form
editing benchmark. Existing ordinary CFR authoring and export limits were not
raised.

## Export from the original at 720p

**Tested locally in signed-in Chromium with the actual export worker.** After
deleting the editing copy, the author queued and downloaded a private 1280×720
MP4 of the saved 4K cut. Independent FFmpeg decoding checked the expected
color identity on all 60 output frames. The worker checked exactly two
seconds at 30 fps, one video stream, and BT.709 tags. The original bytes were
unchanged; another member could not fetch the download.

For a second export, the test altered a byte of the stored original after
queueing. The worker rejected the digest mismatch and published no download.
It did not attempt to use a proxy, even though the input is eligible for one.

This specific render branch verifies a single, unmodified 3840×2160 silent
AVC source, pinned to its original bytes, on a 1280×720 timeline. It permits
one zero-offset segment of at most 60 frames without layers, chapters,
captions, or soundtrack. The renderer does not raise decoder limits for
other inputs. This is not an export at 4K, universal color parity, or
long-form qualification.

The existing full Studio browser journey also passed on a separate fresh
database, including recipe conversion, still exports, standard CFR cuts,
mixed still/video, independent soundtrack, and selectable caption exports.

## Exact frame scrubbing

New worker receipts include a small versioned index of closed AVC decode
windows. PostgreSQL commits the index with readiness and caps its serialized
size. The server checks the owner, project revision, source range, copy
checksum and index seal before serving private metadata. Older copies and
copies with a missing or invalid index remain available for normal playback
when their bytes are valid, without claiming exact seeking.

Studio's **Scrub by frame** fetches the bound index and verifies the MP4 digest
once on opening. Each seek decodes only the selected closed window of at most
six packets, keeps only the selected picture, and closes decoded frames and
the decoder on completion, cancellation, or failure. It does not use native
media seeking or ask FFmpeg to run on each seek.

**Tested through signed-in Studio in Chromium.** The real queue worker
produced an editing copy of a 60-frame range from a synthetic 4K original.
Each source frame carried its own eight-bit picture barcode. The keyboard
traversed the range backward across the keyframe boundaries; all 60 displayed
barcodes matched their saved source-frame numbers. Unavailable index fell
back to normal playback. The API refused unauthorized, stale, tampered and
out-of-range inputs. The original-backed export and changed-original denial
still passed. Mobile, other codecs, longer footage, and full timeline
scrubbing are not verified by this fixture.
