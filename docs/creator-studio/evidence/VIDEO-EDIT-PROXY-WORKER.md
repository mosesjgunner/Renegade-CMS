# Video Studio: private edit-copy processor

This slice creates an edit copy inside a worker-capable service, not a new
Studio control. No public route, queue handler, durable copy, or proxy
registration is added. Export and project editing still resolve the original.

The service checks the actor's creator policy and exact private original,
including site, owner, blob, checksum and size. It rechecks the pin before
allocating temp storage and after encoding, and verifies the materialized bytes
against the pin. The narrow recipe accepts silent AVC, square-pixel 16:9
BT.709 SDR with exact 30 fps timing, up to 3840×2160, 80 MiB and 360 source frames.
One request covers at most 60 presentation frames. FFmpeg uses a fixed local
recipe, a 30-second deadline, bounded thread/allocation settings, and a 4 MiB
output ceiling. The service independently verifies decoded-window packet
coverage, real IDRs, dimensions, timing and output digest before returning an
internal receipt. One PostgreSQL advisory lock prevents simultaneous proxy
encoding in this processor. It does not deduplicate completed work.

## Qualification

On a fresh PostgreSQL 17 release acceptance database and local private storage:

```sh
node --import tsx tests/video-project/edit-proxy-worker.mts
```

The synthetic fixture uploads a 270-frame 4K video through the private Creator
Studio upload path. The expected 360p derivative consists of frames 196–255
with a hard picture cut at source frame 220. The test decodes all 60 output
frames and checks both sides of that cut, receipt and digest, forbidden actor,
source-pin substitution, modified stored bytes, concurrent worker lock,
out-of-range selection, stop after temp allocation, unchanged pinned original,
and temporary-file cleanup. It runs the production helper directly rather than
claiming a registered queue job or real browser preview.

## Proposed queue and lifecycle

1. Admit a single durable owner/site-scoped job record per exact server-captured
   source checksum, profile version and original frame range. Use a unique key
   and transactional admission so requests from two tabs get the same job.
   Apply combined active-job, per-day processing and derivative storage limits
   before enabling admissions. The helper's per-window quota check is not a
   daily quota or a storage accounting system.
2. Give the PostgreSQL worker the job ID only. Resolve capabilities and pin
   again before processing, persist verified bytes in private storage, and
   publish readiness only after checksum and size match. Keep proxy lifecycle
   separate from public variants; persist the original separately and never
   resolve edit copies as export originals.
3. Prove retry and cleanup across a worker stopped before and after storing
   bytes but before publishing readiness. Use a private ready-only download
   capability that rechecks site and ownership. No redirect to a public URL.
4. Only then wire preview selection for the verified window and test its exact
   frame mapping. If the receipt, pin or file is unavailable, leave preview
   explicitly unsupported. Longer/variable-rate sources, distributed storage,
   cancellation while encoding or while writing durable storage, and sustained
   low-resource performance need separate proof.

See [the isolated browser and 4K export experiment](VIDEO-EDIT-PROXY-WINDOW-POC.md)
for independent frame markers and bounded Chromium seeking.
