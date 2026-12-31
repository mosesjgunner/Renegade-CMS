# Media intake and derivative lifecycle (CARP-04)

This document is the operator/Integrator view of how media enters
Renegade, when derivative renditions are produced, and the frozen
intake contract CARP-06 (Agent B) builds against. The code surfaces
are `src/modules/media/variant-contracts.ts` (derivative contract v1),
`src/modules/media/upload-staging.ts` (`mediaIntakeContract` v1),
`src/modules/media/variants.ts` (generation + queueing) and
`src/modules/media/workflow.ts` (intake/attach service).

## Derivative recipes and demand classes

Every registered recipe in `standardRecipes` carries a CARP-04 demand
class (`VariantRecipe.demand`). Demand is scheduling metadata only —
it is not part of `recipeFingerprint`, so reclassifying a recipe never
invalidates existing renditions, URLs or storage keys.

| Recipe    | Demand      | Principal consumers                                            | When it is generated                                                 |
| --------- | ----------- | -------------------------------------------------------------- | -------------------------------------------------------------------- |
| hero      | publication | Content hero rendering, lead imagery                           | At intake (queued by upload/finalize)                                |
| og        | publication | Social/OG cards, default social image                          | At intake (queued by upload/finalize)                                |
| thumbnail | editorial   | Media library grids, media picker                              | When an editor attaches the asset to content, or on explicit request |
| inline    | editorial   | Article/body rendering (`ResponsiveMedia` default), portfolios | When an editor attaches the asset to content, or on explicit request |
| square    | optional    | Builder layout blocks (1:1)                                    | Only on an explicit request naming the recipe                        |
| portrait  | optional    | Builder layout blocks (3:4)                                    | Only on an explicit request naming the recipe                        |
| wide      | optional    | Builder layout blocks (16:9)                                   | Only on an explicit request naming the recipe                        |

Scheduling rules (with `CARP_MEDIA_DEMAND_DRIVEN=on`):

- **Intake** (single-shot upload, resumable-session finalize, and the
  session recovery paths) queues exactly the publication set. A raster
  image asset is created in `processingState: 'processing'` and only
  becomes `ready` when the queued publication work completes
  (`processAssetVariants` writes the terminal state). If admission
  refuses the queue, the asset returns to `ready` (the original serves
  immediately) and the missing renditions report as **deferred** in
  the derivative status surface — never silently complete.
- **Attach** (`attachMediaToContent`) is the editorial demand signal:
  it queues the publication + editorial sets for the attached image.
  Queueing goes through the CARP-02 guarded admission; its in-lock
  idempotency dedupe collapses concurrent attaches/publishes onto one
  job, and PERF-10 rendition reuse means ready renditions are never
  re-encoded by the extra pass.
- **Explicit requests** (variants API `POST`, `regenerateVariants`)
  keep their pre-CARP-04 semantics: named recipes, or all recipes when
  unspecified; `force` still means regenerate.
- **Public delivery never encodes.** `GET /media/[id]?variant=…`
  serves only ready renditions; a missing one answers
  `503 + Retry-After` (and an explicitly requested missing format
  likewise). Responsive rendering only emits URLs for ready renditions
  and otherwise falls back to the original object. No public HTTP
  route runs Sharp or FFmpeg.
- Flag off (`CARP_MEDIA_DEMAND_DRIVEN` unset/other) restores the exact
  legacy behavior: intake queues all recipes and assets are created
  `ready`. That is the rollback path; no data migration is involved
  either way.

## Derivative status surface

`GET /api/media/[id]/variants` returns, beside the rendition rows, a
`derivatives` summary (`summarizeDerivativeStatus` in
`variant-contracts.ts`): every registered recipe with its demand class
and state (`ready | processing | failed | missing`), the list of
recipes with no rendition record at all (`deferred`), and
`publicationReady` — true only when every publication-class recipe has
a ready rendition. A recipe counts as ready when any of its records is
ready: a failed regeneration never un-readies a serving rendition
(last-known-good).

An admission refusal on the variants `POST` is a deferral, not an
error: the route answers `503` with the CARP-02 typed code
(`queue_at_cap` = defer with alternatives, `queue_unavailable` =
retry later) instead of a generic 500.

## Intake contract (frozen for CARP-06, version 1)

Published as `mediaIntakeContract` in
`src/modules/media/upload-staging.ts`:

- **Authorization.** Session operations are bound to the owning member
  (a site role never grants another publisher's resumable bytes) and
  require `content.edit` on the session's site scope, checked before
  body bytes are accepted. Attach requires the same permission and
  refuses tombstoned/quarantined/failed assets. Cross-site attach is
  refused.
- **Resumable upload.** `POST /api/media/sessions` → chunked
  `PATCH|PUT /api/media/sessions/[id]` (`Content-Range`, ≤ 8 MiB per
  chunk, session chunk size `min(8 MiB, max(256 KiB, ceil(size/100)))`)
  → `POST` finalize, `DELETE` cancel, `GET` safe resume metadata.
  Chunk retries must carry identical bytes (409 otherwise). Sessions
  live 24 h; expired staging is removed by the cleanup worker.
- **Verified finalize.** Assembly streams the chunk files through one
  incremental SHA-256 — the whole file is never buffered — re-verifies
  every chunk hash, and fails finalize (400, session marked failed
  with a user-visible reason) when a declared expected checksum does
  not match. Finalize is restart-safe and idempotent: the asset is
  recovered by its `sourceUploadSessionId` identity, never duplicated.
  Staged chunks assemble into exactly one `original`, which is moved
  into content-addressed storage; identical bytes are stored once per
  site (checksum dedupe), so a duplicate upload creates no second
  master and no second set of rendition encodes.
- **Bounded whole-file paths.** The single-shot upload API and the
  browser uploader's pre-hash operate on whole files by design; both
  are bounded by the configured upload cap (`MEDIA_MAX_UPLOAD_BYTES`,
  default 25 MiB, hard ceiling 100 MiB). Everything larger, and every
  resumable flow, streams. The browser-supplied checksum is a
  pre-check only — finalize re-verifies server-side.
- **S3 staging (optional).** When the storage driver is S3, direct
  browser PUTs use `presignS3Put`: the signature binds object key,
  content type and a ≤ 15-minute expiry. The one production consumer
  (community message attachments) records the claimed size/MIME at
  presign time and verifies the actual object after upload (size and
  sniffed MIME must match the claim, expiry enforced) before the
  attachment can become `clean`. S3 is never required: the local
  driver implements the same storage contract with atomic writes.
- **Admission semantics.** All generation queueing uses the CARP-02
  guarded wrapper. A refusal is never a completed enqueue; see the
  deferral rules above.

## What CARP-04 did not change

Storage provider and object layout, original masters and their URLs,
verified-access semantics on delivery (published-use policy, rights
expiry, private links, range serving), video delivery (CARP-03), and
the recipe catalog's dimensions/qualities/versions are all untouched.
Existing ready renditions remain valid and are reused, never
regenerated, by the new scheduling.
