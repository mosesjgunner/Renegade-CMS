# CARP-00 — Audit, baseline and decision record (Agent A)

**Status: PARTIAL — audit complete; baseline measured for the video pipeline
and queue paths; live container-profile baselines DEFERRED (no Docker daemon
on this rig). No implementation, no PR, no push. Stop at review.**

| Field                                    | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source SHA (pinned)                      | `be94414deae8ce9a668a614126972b37e12f3727` (fresh GitHub main, fetched 2026-12-29 ~08:55 CT; matches the expected post-merge SHA exactly)                                                                                                                                                                                                                                                                                                                                                                            |
| Branch / worktree                        | `carp-00-audit` (local only, unpushed) at `~/workspace/carp-00-tree`                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Package / deployment config              | `package.json` version `0.5.1`; Next `16.5.2`; **Payload `3.90.2`** (declared in package.json AND verified in installed `node_modules/payload/package.json`); Sharp `0.35.5`; `harper.js ^3.2.0`; `compose.production.yaml` `DEPLOYMENT_PROFILE` default `Standard`, `APP_VERSION 0.5.1`                                                                                                                                                                                                                             |
| Companion files                          | ALL THREE received and read: `Renegade-CARP-Research-and-Architecture.md` (audit pin `ceda3964`, 2026-12-25), `Renegade-CARP-Remux-Proof.py`, `Renegade-CARP-Remux-Receipt.json` (supplied PASS, FFmpeg 7.1.6). Fresh proof run attached (§3).                                                                                                                                                                                                                                                                       |
| Outstanding parallel work at audit start | AI-edit delivery prep in flight on Harbor's side (AI-EDIT-01 slice 1 recompose/gauntlet); dots' APP-PRO stack merged this morning (PRs #427–#433, main at `be94414d` via #434 CSI-05G); Agent B running CARP-05A in parallel (Cosmo).                                                                                                                                                                                                                                                                                |
| Environment                              | PostgreSQL 16 local (confirmed up, `pg_isready` accepting); disposable DB `carp00_release_acceptance` created for this audit, migrated 258/258 with this tree (`npm run db:migrate`, exit 0, 493 public tables); env from `~/workspace/18b-mig.env` + `ALLOW_FIXTURE_SEED=true`; FFmpeg 9.1 (host); host 4 vCPU visible / 8 GB RAM shared cell; **no Docker daemon** (`docker info` cannot connect)                                                                                                                  |
| Contention record                        | Harbor's AI-edit gauntlet ran on this box ~08:51–08:57 CT today. **No CARP-00 baseline measurement was taken inside that window** (that period covered only fetch/worktree setup, including one disk-quota failure). All measurements below were taken after 09:00 CT. Separately, this lane's own `npm ci` (09:00–09:03 CT) preceded the queue/video runs; video baseline runs are single-job and self-instrumented, and are reported with raw per-run numbers so any residual contention is visible in the spread. |

Drift since the research snapshot (`ceda3964`, Dec 25) and the Dec 25 RE-00-era
state: **104 commits**, 191 files changed under `src/modules`; **two new module
directories — `app-builder` and `location`** (43 → 45 entries in `src/modules`;
the research doc's "41 module directories" reconciles exactly as 41 dirs + the
2 registry files at its pin). The research doc's "no shipped app-builder found"
is **stale**: APP-PRO merged Dec 28–29 and `src/modules/app-builder/` (incl.
`build-worker.ts`, queue `app-builder` — see inventory) is live on main. Module
file count 1,050 → **1,146**; API `route.ts` files 383 → **390**.

---

## 1. Inventory — domains and expensive operations — **PASS**

Method: full-tree grep + targeted source reads at the pinned SHA. Counts are
OBSERVED (grep at `be94414d`); per-row executor/candidate markings are OBSERVED
where a callsite was read, INFERRED where marked. Totals: **43 module
directories, 44 registered job task slugs across 12 `tasks.ts` files, 67
non-test `payload.jobs.queue` callsites, ~46 FFmpeg/ffprobe source files, 12
Sharp source files, 5 compose worker/web profiles.**

Queue names actually used at callsites: `operations` (51), `media` (10),
`commerce` (10), `analytics` (3), `media-heavy` (2), plus `APP_BUILD_QUEUE`
(app-builder). Admission caps (`job-admission.ts`): operations 20,000 · media
5,000 · media-heavy 1,000 · commerce 5,000 · analytics 1,000 · default 100.

### 1a. Job registrations (all OBSERVED — `src/modules/*/tasks.ts`)

| Domain          | Task slugs                                                                                                                                                                                                                                                                                                                                                | Queue(s)              |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| analytics (2)   | analytics-retention-cleanup, analytics-rollup-aggregation                                                                                                                                                                                                                                                                                                 | analytics             |
| audience (3)    | audience-email-delivery, audience-newsletter-dispatch, audience-automation-resume                                                                                                                                                                                                                                                                         | operations            |
| commerce (5)    | commerce-abandon-checkouts, commerce-process-payment-event, commerce-reconcile-payments, commerce-reconcile-subscriptions, commerce-reconcile-referrals                                                                                                                                                                                                   | commerce              |
| editorial (4)   | editorial-publish, media-upload-cleanup, community-message-attachment-cleanup, community-message-attachment-scan                                                                                                                                                                                                                                          | operations            |
| media (10)      | video-process, media-usage-reconcile, podcast-import-media, podcast-recording-finalize, podcast-conform-track, podcast-render, podcast-transcribe, podcast-recording-cleanup, media-peaks, audio-recipe-task (+ media-import / media-render / media-variant-generate / media-transcribe / media-tts declared via the media task factory in the same file) | media / media-heavy   |
| network (2)     | network-delivery, renegade-delivery                                                                                                                                                                                                                                                                                                                       | operations (INFERRED) |
| operations (8)  | operations-heartbeat, operations-forced-failure, execution-outbox-dispatch, execution-outbox-handle, webhook-delivery-dispatch, operations-backup, operations-jobs-retention, operations-queue-depth-sample (+ operations-audit-retention)                                                                                                                | operations            |
| portability (1) | migration-import-run                                                                                                                                                                                                                                                                                                                                      | operations (INFERRED) |
| quality (1)     | quality-scan                                                                                                                                                                                                                                                                                                                                              | operations (INFERRED) |
| releases (1)    | content-release-execute                                                                                                                                                                                                                                                                                                                                   | operations (INFERRED) |
| social (2)      | social-publish, social-digest                                                                                                                                                                                                                                                                                                                             | operations (INFERRED) |
| telecom (2)     | audience-telecom-delivery, audience-telecom-dispatch                                                                                                                                                                                                                                                                                                      | operations            |

Worker profiles (OBSERVED, `compose.production.yaml` + `src/scripts/run-jobs-worker.ts`,
`WORKER_PROFILE`): default worker (384M), `account` email-account-worker (256M,
profile `email-account`), `media` media-worker (1.0 CPU / 768M, profile
`media-worker`), `media-heavy` (2.0 CPU / 2G, profile `media-heavy`,
`VIDEO_JOB_CONCURRENCY=1`, `VIDEO_FFMPEG_THREADS=1`); web 1,280M; migrate 512M.
All drains go through the sanctioned `runQueueOnce` / `runOperationsQueueOnce`
(advisory-lock serialized per queue, `job-runner.ts`); operations drain reserves
a separate batch of 10 for non-email work so newsletter floods cannot starve
editorial-publish / webhook / backup (HARD-07 F7-7, OBSERVED).

### 1b. Expensive-operation inventory (key rows; full callsite lists in `scratch/callsites.txt`, `scratch/jobs-workers.txt`)

| #   | Operation                                                                  | Path                                                                                                                                                                                                                                                                                    | Initiator                     | Sensitivity                           | Input size                                                               | Phase          | Cost                                              | Output profile                                                      | Current executor                                                              | Durable/offline need                  | Trust boundary                                      | Candidate executor                                                              | Tests/evidence                                             | Mark                                                       |
| --- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------- | ------------------------------------------------------------------------ | -------------- | ------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------- |
| 1   | General video process (probe + 2× libx264 encode + poster + contact sheet) | `src/modules/media/video.ts` `LocalFfmpegVideoProcessor.process`; caller `video-workflow.ts`; task `video-process` (`media/tasks.ts`)                                                                                                                                                   | media upload / operator force | private user media                    | ≤250 MB, ≤15 min (recipe `web-video-v1` v2)                              | ingest         | CPU (FFmpeg subprocess)                           | baseline MP4 ≤1280w CRF23 + HLS (source-res) CRF24 + poster + sheet | server media-heavy worker only                                                | yes — must finish with browser closed | server-only today                                   | remux/streamcopy for eligible sources (CARP-03); client for studio exports      | med-05 verify script; PERF-10/12 receipts; **baseline §4** | OBSERVED                                                   |
| 2   | Media variant generation (Sharp images)                                    | `src/modules/media/variants.ts`; task `media-variant-generate`                                                                                                                                                                                                                          | upload / publish              | private→public derivatives            | image files                                                              | ingest/publish | CPU (Sharp, in-process)                           | responsive variants, version/hash dedupe, missing-object healing    | server worker                                                                 | yes                                   | server                                              | server (keep); client preview only                                              | PERF-10/11 dedupe receipts                                 | OBSERVED                                                   |
| 3   | Media peaks (waveform)                                                     | `src/modules/media/peaks.ts`; task `media-peaks`                                                                                                                                                                                                                                        | media ingest                  | private media                         | audio/video files                                                        | ingest         | CPU (FFmpeg decode)                               | peaks JSON; subprocess metrics on job output                        | server worker                                                                 | yes (canonical)                       | server                                              | client advisory peaks + server canonical (CARP-09)                              | PERF-14 adoption proof                                     | OBSERVED                                                   |
| 4   | Podcast finish render (EDL→master, loudnorm passes, PCM checks)            | `src/modules/podcast-studio/render/render.ts`, `render-service.ts`; task `podcast-render`                                                                                                                                                                                               | creator action                | private media                         | episode-length audio/video                                               | finish         | CPU (many FFmpeg spawns, all metric-tracked)      | master files                                                        | server media worker                                                           | yes                                   | server                                              | client offline export for qualified profiles (B-owned CARP-08); server fallback | pod13-render integration                                   | OBSERVED                                                   |
| 5   | Podcast video render                                                       | `src/modules/podcast-studio/render/video.ts`, `video-service.ts`                                                                                                                                                                                                                        | creator action                | private media                         | video                                                                    | finish         | CPU (FFmpeg)                                      | video master                                                        | server                                                                        | yes                                   | server                                              | as #4                                                                           | —                                                          | OBSERVED                                                   |
| 6   | Audio leveling / loudness measurement                                      | `podcast-studio/render/leveling.ts`                                                                                                                                                                                                                                                     | render pipeline               | private media                         | audio                                                                    | finish         | CPU (FFmpeg)                                      | measurements                                                        | server                                                                        | yes                                   | server                                              | share pure DSP semantics client-side                                            | PERF-14                                                    | OBSERVED                                                   |
| 7   | Audio health / room check / cleanup probes                                 | `podcast-studio/intelligence/audio-health.ts`, `room-check.ts`, `cleanup.ts`; routes `api/podcast-studio/room-check`, `api/admin/audio-engine`                                                                                                                                          | creator / request             | private media                         | bounded clips; **inline preview route can render up to 60 s in-request** | interactive    | CPU (FFmpeg/ffprobe, some in web request)         | diagnostics                                                         | server (partly web process!)                                                  | no                                    | server                                              | local excerpt / bounded job (research P1)                                       | PERF-14                                                    | OBSERVED                                                   |
| 8   | Live relay (long-lived FFmpeg)                                             | `podcast-studio/live/relay-process.ts`, `relay.ts`, `ingest-pump.ts`                                                                                                                                                                                                                    | live session                  | private stream + external credentials | continuous                                                               | live           | CPU continuous                                    | relayed stream                                                      | server (always-on)                                                            | yes                                   | server                                              | server (must stay)                                                              | PERF-14 spawner proof                                      | OBSERVED                                                   |
| 9   | Recording conform                                                          | `podcast-studio/recording/conform-service.ts`, `conform.ts`; task `podcast-conform-track`                                                                                                                                                                                               | recording finalize            | private media                         | recorded tracks                                                          | ingest         | CPU (FFmpeg)                                      | conformed tracks                                                    | server worker                                                                 | yes                                   | server                                              | server                                                                          | —                                                          | OBSERVED                                                   |
| 10  | Creator-studio edit proxies                                                | `creator-studio/edit-proxy-jobs.ts`, `video-project/edit-proxy-worker.ts`                                                                                                                                                                                                               | editor open                   | private media                         | source video                                                             | edit           | CPU (FFmpeg)                                      | private proxies                                                     | server worker (queued)                                                        | no (regenerable)                      | server                                              | client (browser preview already verified two-layer)                             | VIDEO-EDIT-PROXY-_ evidence (19 VIDEO-_ docs)              | OBSERVED                                                   |
| 11  | Creator-studio export render (legacy + still v2)                           | `creator-studio/media-edit-exports.ts` (`renderExport`), `video-project/still-v2-render.ts` (server planner, ≤240 frames), `MediaEditWorkspace.tsx`                                                                                                                                     | creator export action         | private media                         | project                                                                  | finish         | CPU (FFmpeg)                                      | finished file                                                       | **server (universal assumption — HOLD candidates, §6)**                       | yes today                             | server                                              | client-first (B-owned CARP-05/06/07)                                            | VIDEO-P1-\* evidence                                       | OBSERVED                                                   |
| 12  | Transcript assist / synthetic dub                                          | `creator-studio/transcript-assist.ts`, `synthetic-dub.ts`, `media-edit-captions.ts`                                                                                                                                                                                                     | creator action                | private media                         | audio/video                                                              | edit           | external provider or local command (tracked-exec) | captions / dubbed audio                                             | server worker                                                                 | yes                                   | server (provider keys)                              | optional local ASR later (deferred CARP-X)                                      | PERF-14                                                    | OBSERVED                                                   |
| 13  | Graphics render (Sharp in web request)                                     | `src/modules/graphics/render.ts`; route `api/graphics/documents/[id]/render/route.ts`                                                                                                                                                                                                   | creator action                | user content                          | graphic doc                                                              | interactive    | CPU (Sharp, **in request**, ~30 s bound)          | rendered derivative (rights re-checked, approval flow)              | **web process**                                                               | no                                    | server                                              | client Canvas export + queued server reference (CARP-09)                        | —                                                          | OBSERVED                                                   |
| 14  | AI gateway workflows (6 editorial tasks)                                   | `src/modules/ai/gateway.ts`, `workflows.ts`, budget-reservation, rate-limit                                                                                                                                                                                                             | editor actions                | user content                          | text (+media refs)                                                       | edit           | external provider API cost                        | suggestions/drafts (never auto-publish)                             | server (owner keys/bill)                                                      | no                                    | server (keys, budget, review)                       | server; optional client inference deferred                                      | AI-EDIT-01 slice 1 (built, no live-provider proof)         | OBSERVED                                                   |
| 15  | Grammar floor + deep check                                                 | `src/modules/editorial/grammar.ts`, `grammar-deep.ts`                                                                                                                                                                                                                                   | editor                        | user text                             | document text                                                            | edit           | CPU (Harper local lib) / external LanguageTool    | suggestions                                                         | server today                                                                  | no                                    | server for deep                                     | client Harper WASM floor (harper.js ^3.2.0 already pinned); server deep stays   | grammar corpus receipts (research §1)                      | OBSERVED                                                   |
| 16  | Quality scan                                                               | `src/modules/quality/service.ts`, `contracts.ts` (`scanLocal` pure fn exists), task `quality-scan`                                                                                                                                                                                      | publish / scheduled           | site content                          | whole site                                                               | publish        | CPU/IO                                            | scan report                                                         | server worker                                                                 | yes (authoritative)                   | server                                              | local draft lint advisory; server authoritative                                 | —                                                          | OBSERVED                                                   |
| 17  | Scheduled publish                                                          | `src/modules/editorial/tasks.ts` `editorial-publish` + `scheduler.ts`; `payload.jobs.handleSchedules` inside `runQueueOnce`                                                                                                                                                             | schedule                      | public content                        | —                                                                        | due-time       | DB                                                | published content                                                   | server worker (poll 10 s default)                                             | yes — core promise                    | server                                              | server (must stay)                                                              | PERF-14 soak (§4)                                          | OBSERVED                                                   |
| 18  | Social publish / digest / listening / inbound poll                         | `src/modules/social/tasks.ts`, `publishing.ts`, `listening.ts`, `inbound-poll.ts`, `activitypub-runtime.ts`                                                                                                                                                                             | schedule / creator            | credentials + user content            | posts/media                                                              | due-time       | external APIs                                     | delivered posts                                                     | server worker                                                                 | yes                                   | server (credentials never client)                   | server; client only adaptation preview                                          | SOI receipts                                               | OBSERVED                                                   |
| 19  | Audience email / newsletter / automation                                   | `audience/tasks.ts`, `automation-executor.ts`, `service.ts`                                                                                                                                                                                                                             | campaign / trigger            | PII (recipients)                      | per-recipient jobs                                                       | send           | external provider + DB                            | deliveries                                                          | server worker (own drain batch)                                               | yes                                   | server                                              | server (must stay)                                                              | HARD-07 F7-7                                               | OBSERVED                                                   |
| 20  | Telecom delivery/dispatch                                                  | `telecom/tasks.ts`, `service.ts` (httpSMS)                                                                                                                                                                                                                                              | trigger                       | PII                                   | messages                                                                 | send           | external API                                      | deliveries                                                          | server worker                                                                 | yes                                   | server                                              | server                                                                          | SOI receipts                                               | OBSERVED                                                   |
| 21  | Commerce payment events / reconciliation / refunds                         | `commerce/tasks.ts`, `subscription-event-processor.ts`, `refund-execution.ts`                                                                                                                                                                                                           | webhook / schedule            | financial                             | events                                                                   | async          | external APIs + DB                                | ledger state                                                        | server worker                                                                 | yes                                   | server (never trust local totals)                   | server (must stay)                                                              | commerce migration tests                                   | OBSERVED                                                   |
| 22  | Operations backup                                                          | `operations/tasks.ts` `operations-backup`; route `api/operations/backup-run`                                                                                                                                                                                                            | schedule / operator           | full DB/media                         | whole install                                                            | scheduled      | IO/CPU                                            | encrypted archive                                                   | server worker (own drain class)                                               | yes                                   | server                                              | server (must stay)                                                              | HARD-12 drills                                             | OBSERVED                                                   |
| 23  | Portability import/export (migration)                                      | `portability/migration/service.ts`, `tasks.ts` (`migration-import-run`), `parse.ts`                                                                                                                                                                                                     | owner action                  | full site data                        | archive files                                                            | import         | CPU/IO                                            | migrated site                                                       | server worker                                                                 | yes                                   | server (authoritative validation)                   | client parse/preview advisory only                                              | CSI-05 receipts                                            | OBSERVED                                                   |
| 24  | App-builder build runs                                                     | `app-builder/build-worker.ts` (own claim query, LIMIT 4, leases), queues via `APP_BUILD_QUEUE`                                                                                                                                                                                          | owner action                  | project + signing material            | project                                                                  | build          | CPU (heavy)                                       | app artifacts                                                       | server (dedicated claim loop, deliberately NOT the ordinary operations queue) | yes                                   | server (signing controlled)                         | server; device build deferred (research §8)                                     | APP-PRO receipts (#427–#433)                               | OBSERVED                                                   |
| 25  | Media import (podcast enclosure fetch etc.)                                | `media/tasks.ts` `media-import`, `podcast-studio/import-media.ts`                                                                                                                                                                                                                       | import                        | remote media                          | remote files                                                             | ingest         | network + IO                                      | local media                                                         | server worker                                                                 | yes                                   | server (SSRF-safe fetch)                            | server                                                                          | POD-02 receipts                                            | OBSERVED                                                   |
| 26  | Upload sessions (chunked, SHA-256, resume/finalize)                        | `src/modules/media/upload-sessions.ts`, `MediaUploader.tsx` (whole-file `arrayBuffer` hash client-side)                                                                                                                                                                                 | creator upload                | private media                         | up to recipe limits                                                      | ingest         | IO + hash CPU                                     | staged→verified media                                               | server + browser hash                                                         | yes                                   | server verifies                                     | incremental client hashing (CARP-04)                                            | CRE-02                                                     | OBSERVED                                                   |
| 27  | Public SSR / presentation                                                  | `src/modules/presentation`, `public` (Puck `VisualEditor.tsx`, `BuilderShell.tsx`)                                                                                                                                                                                                      | visitor / editor              | public content                        | pages                                                                    | request        | CPU per request                                   | HTML                                                                | web process                                                                   | n/a                                   | server SSR stays; editor interactions already local | —                                                                               | PERF-00 A1 baselines                                       | OBSERVED                                                   |
| 28  | Analytics rollup/retention                                                 | `analytics/tasks.ts`                                                                                                                                                                                                                                                                    | schedule                      | event aggregates                      | events                                                                   | scheduled      | DB                                                | aggregates                                                          | server worker                                                                 | yes                                   | server (no raw history to dashboards)               | server                                                                          | —                                                          | OBSERVED                                                   |
| 29  | Execution outbox / webhooks                                                | `operations/tasks.ts` (execution-outbox-\*, webhook-delivery-dispatch), `execution/` module                                                                                                                                                                                             | system                        | payloads                              | events                                                                   | async          | network                                           | deliveries                                                          | server worker                                                                 | yes                                   | server (signing)                                    | server                                                                          | RC4 receipts                                               | OBSERVED                                                   |
| 30  | Hosting provisioning / site-health / releases                              | `hosting/`, `site-health/`, `releases/tasks.ts` (`content-release-execute`)                                                                                                                                                                                                             | operator / schedule           | infra + site data                     | —                                                                        | async          | external APIs / DB                                | provisioned resources, health reports                               | server worker                                                                 | yes                                   | server                                              | server                                                                          | —                                                          | INFERRED (module-level; callsites not individually traced) |
| 31  | Remaining modules with no heavy transform found                            | admin, calendar, collaboration, community, creator-catalog, email, events, experiences, extensions, guided, identity, integrations, live-media (see #8), location, marketplace, monetization, packages, provenance (IPFS snapshot uses Sharp — `provenance/ipfs/snapshot.ts`), starters | various                       | various                               | bounded records                                                          | interactive    | DB/request                                        | CRUD + bounded work                                                 | web/worker per module registry                                                | per module                            | server-authoritative                                | local interaction only                                                          | module registry                                            | INFERRED (screening-level, matches research §1 map)        |

**Video Studio task plan located:** the Creator Studio build pack
(`Renegade_Creator_Studio_Agent_Build_Pack`, owner files) as executed into
`docs/creator-studio/` — CRE-00…CRE-16 results + **19 `VIDEO-*` evidence docs**
(edit-proxy, long-edit, CFR intake/trim/split/slip, stills/captions/chapters,
PiP, shared frame plan, verified ranges) — plus `docs/operations/video-processing.md`
and `docs/podcast-studio/VIDEO.md`. **Open branch work: none** — of 29 remote
heads on GitHub, none is a Video Studio branch (checked 2026-12-29); all Video
Studio work on main is committed evidence. The dots' Video Studio stand-down
(Dec 16) matches this state.

---

## 2. Video pipeline reproduction — **PASS (audit) / production change NOT claimed**

Current pipeline (OBSERVED, `video.ts` at pinned SHA): every `process()` run
executes **5 subprocess commands — 1 ffprobe + 4 FFmpeg — including TWO full
libx264 encodes from the source**:

1. baseline MP4: `libx264 veryfast CRF 23`, `scale='min(1280,iw)':-2`, AAC 128k, faststart;
2. HLS: `libx264 veryfast CRF 24`, AAC 128k, `hls_time 4` — **no scale filter:
   HLS retains source resolution**;
3. poster (1 frame, ≤1280w); 4. contact sheet (320w tile 4x3).

Whole source is held in memory (`Uint8Array`), written to `os.tmpdir()`,
outputs read back whole into memory. Recipe caps: 250 MB / 15 min.

**Double-encoding verdict:** baseline and HLS are _distinct delivery formats_
(progressive MP4 vs segmented HLS) but **the same video essence encoded twice**
at near-identical settings — for an already-compatible AVC/AAC source, the HLS
rendition could be produced by streamcopy from the source (or from one shared
encode) with zero additional encode; today it always pays a second full
encode. They are genuinely distinct only when the delivery profile truly
differs (e.g. a 1080p source whose HLS must stay 1080p while baseline is
capped at 1280w — note the current code does the opposite of a downgrade:
HLS keeps full source res). Poster/contact-sheet are separate cheap frame
extractions, not encodes of the stream.

**Compatible vs incompatible (OBSERVED via baseline runs, §4):** the processor
accepts and transcodes everything probed — compatible AVC/AAC 720p GOP-2s,
1080p long-GOP, no-audio AVC, and VP9/Opus WebM all go through the identical
2-encode path; there is **no eligibility classification at all** today.
Probe rejects only missing/invalid video streams. VP9/WebM transcode is
genuinely necessary; the compatible-AVC case is pure avoidable work.

## 3. Remux proof — **PASS (isolated proof only)**

- Supplied receipt (FFmpeg 7.1.6): PASS, median encode CPU 11.5991 s vs
  streamcopy 0.1456 s (**98.74% lower**), all checks true.
- **Fresh run in this worktree** (script copied to `scratch/`, `TMPDIR` inside
  the worktree; command `python3 Renegade-CARP-Remux-Proof.py --report
remux-receipt-fresh.json`, **exit 0**): **PASS** on **FFmpeg 9.1** — median
  encode CPU 6.7124 s vs copy 0.0916 s (**98.64% lower**); median wall 4.8095 s
  vs 0.0854 s; copy output 4,602,653 B vs encode 3,630,505 B; source 4,458,637 B
  (supplied: 4,462,283 B — fixture bytes differ slightly across FFmpeg
  versions, expected); **all 7 checks true**, incl. long-GOP refused and
  decoded-video-equals-source for copy. Divergence vs supplied receipt is
  version/machine noise only; the verdict and magnitude agree.
- Receipts: `remux-receipt-fresh.json` (fresh), supplied receipt preserved in
  owner files. **This is an isolated synthetic proof, NOT a production pass** —
  it proves nothing about production integration, arbitrary codecs/profiles,
  player seeking, security or multi-tenant isolation (its own `not_proven`
  list, which this audit adopts verbatim).

**Production fixture matrix (derived; for CARP-03):** compatible AVC/AAC 720p
GOP≤4s (eligible) · 1080p AVC requiring genuinely distinct HLS res · long-GOP
(refuse copy) · VFR · rotation/metadata · malformed/truncated · no-audio ·
unsupported audio (AC-3/DTS) · VP9/AV1-in-WebM · 10-bit/HDR · encrypted ·
stale/missing stored segment · concurrent replay · cancel mid-process · force
re-encode — each × {baseline MP4, HLS} with decoded-frame equality, segment
keyframe starts, PTS/DTS and A/V duration checks in the real player.

## 4. Queue-cap bypass reproduction — **PASS (bypass CONFIRMED, OBSERVED)**

Installed package: **Payload 3.90.2** (exact, from `node_modules`).

1. **Unit** — `npx vitest run tests/unit/hard07-job-admission.test.ts` →
   **exit 0, 6/6 pass** (cap table, env override, depth assessor).
2. **Collection-create seam (shipped integration test)** —
   `node scripts/run-integration.mjs tests/integration/hard07-job-admission.integration.test.ts`
   against the fresh disposable DB → **exit 0, 1/1 pass**: direct
   `payload.create` on `payload-jobs` is capped at 100 on a probe queue;
   the 101st create throws the admission error and creates no row; completing
   a row frees capacity. (First attempt against the stale shared acceptance
   DB failed `42P01 relation "payload_jobs" does not exist` — that DB is
   empty; invalid run, discarded. The audit DB was created and migrated
   258/258 instead.)
3. **The bypass itself (audit harness, `scratch/bypass-probe.ts`)** —
   enqueue via the real `payload.jobs.queue` path, task
   `operations-heartbeat`, unique probe queue (cap = default **100**):
   **105 attempts → 105 queued, 0 errors, 105 pending.** The admission hook
   never fired: runtime config shows `jobs.runHooks` unset (Payload's own
   boot warning confirms the registered jobs-collection hooks "will not run
   unless the jobs.runHooks option is set to true"). Sanctioned drain
   (`runQueueOnce`, schedules off) then executed the bypass-queued jobs
   normally — heartbeat's singleton concurrency key completed **1** in the
   drain cycle, 104 remained pending (consistent with PERF-14's soak shape).
   Probe rows deleted afterward (verified 0 remaining). Receipt:
   `queue-bypass-receipt.json`.
4. **Global `runHooks` was NOT changed** (per brief and per the code's own
   warning: enabling it on 3.90.2 breaks the runner — claimed jobs never
   complete; the operations-jobs integration suite fails 2/3 with runHooks
   alone, per `job-admission.ts` / `payload.config.ts` comments, INFERRED
   from those recorded receipts, not re-run here).

**Verdict:** caps are real on the direct-create seam and **absent on the
normal `jobs.queue` enqueue path used by all 67 callsites**. This matches
PERF-14's filed finding (hook inert on `jobs.queue`, filed to PERF-15) and
the research doc's P0. CARP-02's guarded atomic enqueue boundary is the fix
lane; nothing was changed here.

## 5. Baseline — **PARTIAL**

### 5a. Video pipeline baseline (OBSERVED, this rig, FFmpeg 9.1, recipe web-video-v1 v2)

Harness `scratch/video-baseline.ts` (exit 0); full machine-readable receipt:
`video-baseline-receipt.json`. Cold = first run in a fresh process sequence;
3 warm repeats per fixture; identical fixture/profile per run. Every run:
**5 subprocess commands, 2 libx264 encodes**, regardless of eligibility.

| Fixture (12 s unless noted)      | Source B  | Median wall (ms) | Median CPU (ms) | Peak RSS (MB) | Total output B |
| -------------------------------- | --------- | ---------------- | --------------- | ------------- | -------------- |
| compatible AVC/AAC 720p GOP-2s   | 4,797,888 | 11,538           | 15,965          | ~197          | 7,824,727      |
| incompatible 1080p long-GOP      | 9,397,137 | 20,369           | 27,400          | ~367          | 9,247,371      |
| no-audio AVC 720p GOP-2s         | 4,599,610 | 11,082           | 15,030          | ~193          | 7,418,652      |
| incompatible VP9/Opus WebM (6 s) | 735,810   | 5,573            | 7,055           | ~190          | 2,878,813      |

Headline: the streamcopy-eligible 720p fixture pays **~16 s of CPU and ~11.5 s
wall for 12 s of media** through the current pipeline; the remux proof (§3)
shows the HLS stage alone could cost ~0.09 s CPU for the same essence.
Temp disk: pipeline writes source + all outputs under `os.tmpdir()`
(`renegade-video-*`), cleaned in `finally` (PERF-14 smoke: 0 stranded entries).

### 5b. Queue baseline (OBSERVED + prior receipts)

- Enqueue behavior: §4 (105 jobs accepted instantly, no admission cost or refusal).
- Runner/drain: PERF-14 soak on `6474bf89` (3 runs, dedicated DB): 132-job
  backlog drained in ~38.9 s (~3.1 jobs/s for singleton-keyed heartbeat;
  unkeyed work drains 10/class/cycle), job-wait p50 ~19–21 s / p95 ~37 s,
  drain-wall variance <1%. Not re-run at this SHA (the soak vehicle targets
  its own marker DB; re-running it is a CARP-02/12 activity) — marked
  **prior-receipt baseline, INFERRED still-current** (job-runner code is
  unchanged in the drift window except app-builder additions — INFERRED).

### 5c. Deferred baselines (explicit)

- **Lean/core, Standard/core, media-worker container profiles: NOT RUN** — no
  Docker daemon on this rig (same limitation PERF-14 recorded). Pinned caps
  from `compose.production.yaml`: web 1,280M · worker 384M · email-account
  256M · media-worker 1.0 CPU/768M · media-heavy 2.0 CPU/2G · migrate 512M.
  Live cgroup peaks per profile must be taken on a Docker-capable host or CI
  envelope (`.github/workflows/envelope.yml` vehicle exists).
- **Web/public p95: NOT RUN** — no production build on this rig (PERF-00 B1/B2
  carry the same not-run status; ratified budget ≤200 ms warm p95 public,
  ≤250 ms admin read, judged at the frozen candidate).
- **Scheduled-publish due-time lag: NOT directly measured** — worker poll
  interval is 10 s (`WORKER_POLL_INTERVAL_MS` default) and schedules are
  handled inside each drain; PERF-14 job-wait figures (above) are the closest
  existing receipt. A dedicated due-time lag measurement is a CARP-12 item.
- **Owner's 64 GB Xeon / dedicated reference hardware: unavailable** to this
  lane; no numbers extrapolated from this shared dev VM.

### 5d. Host snapshot (OBSERVED)

4 vCPU visible, 8,189,768 kB RAM total, PostgreSQL 16 local, Node 24.22.1,
FFmpeg 9.1, load average at baseline start ~1.3 (falling, post-contention
window). This VM is a shared, CPU-throttled cell — absolute numbers are
baseline-for-this-rig only, per the pack's no-extrapolation rule.

## 6. ADR proposal — CARP-ADR-01 (PROPOSED, for owner ratification)

**Title:** Compute allocation: client-first where capable, reuse-first,
server-authoritative. **Status:** proposal from CARP-00; reconciled with
`Renegade-CARP-Research-and-Architecture.md` §§2–4 and with the ratified PERF
budgets (below) — it overrides none of them.

1. **Execution ≠ authority.** Four execution targets — local interactive,
   local worker, server light (request-bounded metadata/validation only),
   server queued — selected per operation by a versioned compute policy
   (`client-preferred | adaptive | server-preferred`), **independent of
   deployment profile and module activation**. Server remains authoritative
   for identity, authorization, rights, billing, scheduling, publication,
   moderation, persistence and verification. Browser capability hints never
   authorize anything.
2. **Reuse order (mandatory):** existing verified artifact → eligible
   streamcopy/remux → capable present client → admitted server worker →
   explicit defer with alternatives. No silent quality downgrade; no
   automatic upload of private media; explicit target choice respected.
3. **WorkSpec / Decision / Receipt** attach to existing domain job and
   provenance records (video project v2, podcast EDL, media recipes,
   graphic documents). No second queue, no new draft format. Fingerprint =
   source digest + recipe + version + output profile + engine version,
   tenant-scoped; reuse requires rights/site/dependency checks and physical
   outputs present and verified.
4. **Admission is part of the contract:** no heavy work is advertised as
   capped until the cap is proven on the real enqueue path (CARP-02).
   Reservations are atomic, scoped, fenced, lease-bounded; long work never
   holds the admission lock; critical publishing is never starved by media.
5. **Deployment invariants:** Lean/Standard core must publish and operate
   with heavy media workers absent; **no mandatory heavy worker; changing
   deployment profile changes no site schema**; **no global COOP/COEP**;
   **no mandatory cloud services** (S3-style staging optional only behind an
   existing qualified adapter; local disk first-class); no new broker/queue
   infrastructure — PostgreSQL/Payload jobs + SSE remain.
6. **Limits, quality, old data (explicit):** recipe caps (250 MB / 15 min
   video today) remain until separately ratified; streamcopy preserves
   source quality/bitrate and may _increase_ bytes (proof: copy output
   4.60 MB vs encode 3.63 MB) — a byte-size delivery budget may legitimately
   require an encode; browser support is per-codec/profile and must fail
   with explicit alternatives, never silent degradation; **all pre-CARP
   projects, media records and v2 outputs remain readable**, native server
   renderers stay available until parity is proven per surface; client
   exports are user-authored, format-verified outputs — never labelled
   reference-verified.
7. **PERF reconciliation:** ratified budgets (owner, Dec 10, 2026 —
   `perf-budgets-ratification-2026-12-10.md`, carried in
   `scripts/performance/regression-record.json`) stand untouched: public
   warm p95 ≤200 ms, admin read p95 ≤250 ms, initial public JS ≤150 KB,
   artifact ≤300 MB, 0 bundle leakage, 0 OOM kills. CARP adds only:
   _no unnecessary encoder call for a qualified case_ (hard invariant) and
   the research doc's proposed ≤10% same-load web/publishing p95 delta for
   new qualified paths — **proposed, requires owner ratification against
   baseline variance** (CARP-12), not adopted by this ADR.

**Dependency map (implementation order):** CARP-01 contract ← this ADR →
CARP-02 admission (blocks any advertised server fallback) → CARP-03
streamcopy (needs 01 profiles + 02 admission) → CARP-04 derivatives/intake;
Agent B: 05A proof (parallel, isolated) → 05B (needs frozen 01) → 06 (needs
02+04 contracts) → 07/08/10; CARP-09 after 04 + full 05 + merged 06;
CARP-11 after 02–10; CARP-12 last, owner-gated. Shared-file ownership per
the pack (A: core types/config, migrations, queue, media backend, lockfiles;
B: browser/studio/podcast UI domains).

**Exact implementation risks:**

- Payload 3.90.2 hook seam: any admission design that relies on collection
  hooks on the `jobs.queue` path will silently not fire (proven §4); a
  framework upgrade to fix it risks the known runHooks runner breakage.
- Runner claim semantics (no FOR UPDATE/SKIP LOCKED upstream) mean parallel
  drain scaling deadlocks (40P01, RC4-15 receipts) — admission must not
  invite replica workers.
- Whole-file in-memory media handling (source + outputs as buffers) caps
  input size and multiplies RSS at 1080p+ (367 MB peak observed for 12 s of
  1080p with 1 thread); streamcopy must not reintroduce whole-file copies.
- HLS streamcopy eligibility is fail-closed territory: GOP/timestamp/color/
  rotation misclassification ships broken or degraded playback publicly.
- Client execution variance (codecs, memory, tab closure) can strand
  creator work if journaling/recovery is weaker than the server path it
  replaces; old renderers must remain until parity receipts exist.
- Two agents editing shared media/queue surfaces concurrently (A/B lanes)
  — mitigated by the pack's single-writer ownership, but CARP-01's freeze
  is on the critical path for B05B.

## 7. Video Studio holds — **PASS**

Old Video Studio work that assumes **universal server render** and is HELD
pending owner approval (nothing else is held; all committed evidence is
preserved untouched):

- **Legacy editor export path** — `MediaEditWorkspace.tsx` export action →
  `media-edit-exports.ts` `renderExport` (server FFmpeg builds the finished
  file for every export).
- **Still-v2 server planner/renderer** — `video-project/still-v2-render.ts`
  (server-side render of the finished timeline; one path bounded to 240
  frames), and any unbuilt prompt slices that extend it as the _only_
  export route.
- Any future Video Studio prompt whose export/finish step names a server
  render as the sole path, until the owner approves the CARP-05/06/07
  client-export direction.

NOT held: edit proxies, CFR intake/trim/split/slip, captions/chapters,
checkpoints, preview (already two-layer browser-verified), and all unrelated
launch work.

## 8. Owner-blocking decisions (verbatim list)

1. Ratify or amend **CARP-ADR-01** (§6), including the compute-policy modes
   (`client-preferred | adaptive | server-preferred`) and the opt-in-first
   default for existing installations.
2. Ratify or reject the proposed **≤10% same-load web/publishing p95 delta**
   for new qualified CARP paths (research doc proposal; CARP-12 cannot lock
   its gate without this).
3. Approve lifting the **Video Studio holds** (§7) — i.e. confirm the legacy
   server-render export prompts stay held until CARP-05/06/07 land, or name
   exceptions.
4. Decide the **queue-admission fix strategy** for CARP-02: guarded atomic
   enqueue wrapper on Payload 3.90.2 (recommended by the pack) vs a Payload
   upgrade to a version where `runHooks` is safe — the upgrade path is a
   framework change with runner-breakage history and needs its own gate.
5. Provide (or defer) a **Docker-capable qualification host / owner Xeon
   access** for the deferred Lean/Standard/media-tier container baselines
   (§5c); without it CARP-12's matrix stays partial.
6. Confirm **byte-size vs quality policy** for streamcopy: when a compatible
   source's bitrate exceeds the delivery budget, is an encode required
   (storage/bandwidth cost) or is source quality preserved (CARP-03 profile
   decision)?

## 9. Commands and exit codes (this audit)

| Command                                                                                                         | Exit                  | Result                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `git fetch https://github.com/mosesjgunner/Renegade-CMS.git main:refs/gh/main`                                  | 0                     | `be94414d…` (matched expected)                                                                                                                                                                                                                                                                                                                                                              |
| `git worktree add -b carp-00-audit … be94414d` (1st attempt)                                                    | 1                     | **disk quota exceeded** (account quota, `df` showed space); freed by removing `node_modules`/`.next` from merged CSI trees + npm cache; 2nd attempt 0                                                                                                                                                                                                                                       |
| `npm ci --no-audit --no-fund`                                                                                   | 0                     | deps installed; payload 3.90.2 verified                                                                                                                                                                                                                                                                                                                                                     |
| `python3 scratch/Renegade-CARP-Remux-Proof.py --report remux-receipt-fresh.json`                                | 0                     | PASS (§3)                                                                                                                                                                                                                                                                                                                                                                                   |
| `npm run db:migrate` (disposable `carp00_release_acceptance`)                                                   | 0                     | 258/258 migrations                                                                                                                                                                                                                                                                                                                                                                          |
| `npx vitest run tests/unit/hard07-job-admission.test.ts`                                                        | 0                     | 6/6 pass                                                                                                                                                                                                                                                                                                                                                                                    |
| `node scripts/run-integration.mjs tests/integration/hard07-job-admission.integration.test.ts` (stale shared DB) | 1                     | invalid run — `payload_jobs` missing (empty DB), discarded                                                                                                                                                                                                                                                                                                                                  |
| same, against audit DB                                                                                          | 0                     | 1/1 pass                                                                                                                                                                                                                                                                                                                                                                                    |
| `npx tsx scratch/bypass-probe.ts`                                                                               | 0 (run 1)             | bypass reproduced (§4); receipt `queue-bypass-receipt.json`                                                                                                                                                                                                                                                                                                                                 |
| `npx tsx scratch/bypass-probe.ts` (reproducibility re-run)                                                      | 124 (wrapper timeout) | probe reproduced **identically** (105/105 queued, bypass true, 1 drained, rows cleaned to 0 — this run's receipt is the filed `queue-bypass-receipt.json`, probe queue `carp00-bypass-44ba21d7`); the 124 is the outer 600 s timeout killing a process that had printed its receipt but did not exit (open Payload/DB handles on shutdown) — a harness-exit wart, not a measurement failure |
| `npx tsx scratch/video-baseline.ts`                                                                             | 0                     | receipt `video-baseline-receipt.json` (§5a)                                                                                                                                                                                                                                                                                                                                                 |

Scratch (harnesses, logs, fixtures) is under `scratch/` beside this file and
is evidence tooling, not production code. The disposable audit DB
(`carp00_release_acceptance`) may be dropped after review; the integration
test's own 101 probe rows remain in it as its receipt residue.
