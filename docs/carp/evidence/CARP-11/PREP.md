# CARP-11 — prep (Agent A): callsite inventory + enforcement test design

**Status: PREP ONLY.** Prepared in the optional 09/11 prep lane
after CARP-04, while CARP-06 integrates. The formal CARP-11 gate
requires all of CARP-02–10 merged (including B08/B10) and is run
against the integrated tree — this snapshot, taken on main
`9c026cdc`, is the working baseline the formal lane regenerates and
diffs, not the gate itself. Nothing in production code changed.

Machine-readable inventory: `inventory.json` beside this file,
regenerable with `node docs/carp/evidence/CARP-11/generate-inventory.mjs [git-ref]`.
Lane record: `docs/carp/evidence/CARP-0911-PREP/RESULT.md`.

## 1. Inventory summary (main `9c026cdc`)

| Surface                              | Count                                    | Reading                                                                                                                                                                                                                                                   |
| ------------------------------------ | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sharp call lines                     | 17 in 11 files (12 files import `sharp`) | §2.1                                                                                                                                                                                                                                                      |
| FFmpeg resolver importers            | 20 files; spawn/execFile lines in 12     | §2.2                                                                                                                                                                                                                                                      |
| Registered task slugs (`*/tasks.ts`) | 57                                       | The job surface CARP-11 must verify admission over                                                                                                                                                                                                        |
| Files referencing `queueJobGuarded`  | 44                                       | The CARP-02 guarded wrapper is the production enqueue path                                                                                                                                                                                                |
| Raw `jobs.queue(` lines in `src/`    | **8**                                    | 2 are the wrapper's own internals in `job-admission.ts` (lines 384, 513); 6 are operator/drill scripts (`hard09-snapshot`, `hard12-drills`, `hard14-soak` ×2, `perf14-queue-soak` ×2). **Zero production callsites enqueue outside the guarded wrapper.** |

The last row is the prep lane's headline verification: CARP-02's
"only production enqueue path" claim still holds on current main,
mechanically re-checked, not re-asserted from CARP-02's record.

## 2. Callsite classification

Disposition vocabulary is CARP-11's own: _already efficient_ /
_local_ / _eligible reusable_ / _server worker mandatory_ /
_deferred with rationale_. Classifications below are prep-level
(file + entry context); the formal lane confirms each against the
integrated tree.

### 2.1 Sharp (11 files with call lines)

| File                                                             | Context                                                              | Prep disposition                                                                                                    |
| ---------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `src/modules/graphics/render.ts`                                 | **Web-request path**: full render inside the request                 | CARP-09 removes from web path (queued fallback + local render); then _server worker mandatory_ for the fallback leg |
| `src/modules/media/variants.ts`                                  | Queued `media-variant-generate` worker path; CARP-04 demand-governed | _Already efficient_ (reuse + demand classes); stays allowlisted                                                     |
| `src/modules/media/tasks.ts`                                     | Task handlers (imports `sharp`; no direct call line)                 | _Server worker mandatory_, allowlist via variants/task seam                                                         |
| `src/modules/creator-studio/media-edit-stills.ts`                | Studio still encode, timeout-bounded (B domain)                      | _Eligible reusable / local_ — CARP-09/10 seam question, B-owned                                                     |
| `src/modules/creator-studio/studio-upload.ts`                    | Upload-path image handling (B domain)                                | Verify in formal 11: bounded probe vs encode                                                                        |
| `src/modules/creator-studio/submission-source.ts`                | Submission source prep (B domain)                                    | _Deferred_ — B-domain disposition at formal 11                                                                      |
| `src/modules/creator-studio/submissions.ts`                      | Metadata probe only (`.metadata()`)                                  | _Already efficient_ (bounded verification seam)                                                                     |
| `src/modules/creator-studio/video-project/still-v2-render.ts`    | Still render (B domain)                                              | _Deferred_ — B-domain disposition at formal 11                                                                      |
| `src/modules/app-builder/android-template.ts`, `ios-template.ts` | App icon/splash rasterization in the build pipeline, pixel-capped    | _Server worker mandatory_ (build job), allowlist                                                                    |
| `src/modules/commerce/fulfillment-mapping.ts`                    | Metadata + raw decode for fulfillment mapping                        | _Already efficient_ if probe-only; formal 11 verifies no encode hides behind it                                     |
| `src/modules/provenance/ipfs/snapshot.ts`                        | Snapshot rasterization for IPFS pinning                              | _Server worker mandatory_ (queued snapshot path), allowlist                                                         |

### 2.2 FFmpeg (20 resolver importers; execution in 12)

Execution concentrates where it should: `media/video.ts` +
`media/video-delivery.ts` (CARP-03 streamcopy path, queued
`video-process`), `media/peaks.ts` (queued `media-peaks`), and the
podcast/creator render services (B domain: `podcast-studio/render/*`,
`recording/conform-service.ts` — the one direct `spawn` outside
`media/ffmpeg.ts`, still through `resolveFfmpegBinary` — plus
`intelligence/*` analysis probes and `live/relay-process.ts`).
Route-level references (`api/podcast-studio/*`, readiness,
capability UI) resolve status/probe only; the formal lane verifies
no route spawns an encode directly. `scripts/verify-med05-video.ts`
is a verification script, not production.

### 2.3 Enqueue surface

57 task slugs across 19 `tasks.ts` files; enqueue flows through
`queueJobGuarded` in 44 files. The CARP-11 scanner design (§3.2)
keeps both facts mechanically true instead of periodically
re-audited.

## 3. CARP-11 regression/enforcement test design

### 3.1 Static encode-boundary rule

Extend the existing boundary-check pattern (`scripts/check-boundaries.mjs`,
run as `npm run check:boundaries`) with an encode-entrypoint rule:

- **Rule:** a `sharp(` call, a `spawn`/`execFile` of a resolved
  FFmpeg binary, or an import of `sharp` / the FFmpeg resolver may
  appear only in files on the allowlist (proposed:
  `docs/carp/evidence/CARP-11/allowlist.json`, seeded from
  `inventory.json` §2 with each entry's disposition + rationale).
- **Seeded-regression proof:** the check ships with a self-test —
  a fixture tree containing one violating file must fail the rule
  and a clean tree must pass it. (The formal lane builds this;
  prep records the requirement so the rule can't be a false-pass.)
- **Exceptions are data, not comments:** an allowlist entry without
  a disposition is itself a check failure.

### 3.2 Admission scanner

A CI-runnable regeneration of this inventory (`generate-inventory.mjs`
against the integrated SHA) with two hard assertions:

- raw `jobs.queue(` lines outside `job-admission.ts` internals and
  the named ops/drill scripts: **zero**;
- every `*/tasks.ts` slug's enqueue callsites resolve to
  `queueJobGuarded` (the CARP-02 cross-lane contract: a refusal is
  never a completed enqueue).

### 3.3 Runtime indirect-execution tests

Static rules miss indirection; the formal lane adds integration
coverage in the existing style (subprocess metrics are already
tracked via `trackSubprocess`):

- Public media route under derivative-missing conditions spawns
  **zero** encode subprocesses (CARP-04 proved the image case; 11
  generalizes to graphics + video delivery routes).
- Graphics render request after CARP-09: the web request enqueues
  or serves a ready artifact; subprocess count in-request is zero.

### 3.4 Cross-domain lifecycle (workbook item 5, design)

One scripted lifecycle reusing existing mock adapters only:
local create → approved media (fixture graphic from the CARP-09
prep set) → site page → schedule via mock social delivery →
browser closed → server delivers exactly once → metrics + retry
path. Negative legs in the same suite: failed upload, revoked
rights, cross-site asset, exhausted queue (admission refusal
surfaces as deferral, never a dropped publish). Core-without-media
profile leg: the same lifecycle with media profiles absent must
defer cleanly, per the CARP-01 deployment invariant.

## 4. What prep deliberately did not do

- No allowlist file yet: seeding it is a formal-11 act (it must
  reflect the integrated tree incl. B07/B08/B10, which don't exist
  yet); `inventory.json` is its recorded seed source.
- No boundary-script changes: the enforcement rule lands with the
  formal lane so its seeded-regression proof runs against the real
  rule, not a prep draft.
- No disposition is final: B-domain rows (§2.1/§2.2) are marked
  for B's confirmation at the formal gate, per lane ownership.
