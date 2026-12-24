# SOI-09 — Analytics, benchmarking and decision support

Built 2026-12-24 on fresh main `f7e353f6` (SOI-08 #379 and
WEBSITES-01 #378 merged, union-verified whole), branch
`soi-09-analytics`. Scope adopted by Matthew on 2026-12-23, in
plain words: teach Renegade to **count honestly** — the posts'
numbers from every connected network, the site's own numbers,
and the inbox's service numbers in one place, labeled with
where each number came from; a number that doesn't exist says
so, reach is never added across networks and called people,
and no word of anyone's private messages ever enters a chart,
a report or an export. The scheduled summary is **weekly, on
by default** (his adoption tap). Charter: SOI-00 §7 SOI-09;
acceptance A30–A33. Two earlier lanes were stopped by a
runtime execution-risk guard (at setup, then after recon);
Matthew's proceed words cleared both, and this lane executed
the recon's formed design without redoing it.

## Audit first — what already existed and was NOT rebuilt

- **The first-party analytics module** (consent-gated events,
  deduplication, first/last non-direct attribution, the metric
  dictionary): real and finished-shaped. SOI-09 surfaces
  ACQ-01F's `loadAcquisitionReport` as the report's labeled
  first-party section — no second analytics engine, no
  parallel counting path (A32 rides the existing machinery).
- **The admin analytics route** had already been corrected by
  ACQ-01F: it reported deliveries honestly and marked provider
  metrics unavailable, naming SOI-09 as the seam that would
  wire the ingestion writer. SOI-09 is that wiring; the
  delivery telemetry half of the route is unchanged.
- **The SOI-05 inbox stores + SLA machinery** (`inbox-sla.ts`
  pure business-time math, SLA policy/business hours on
  `social-inbox-settings`): care measures read them; nothing
  was rebuilt.
- **SOI-07's public-metrics fetchers** (`listeningMetricsSourceFor`,
  registered for Bluesky and Mastodon): the same fetchers read
  the owner's own profile for benchmarks — one source shape
  for both sides of a like-for-like comparison.
- **The legacy collector** (`src/modules/social/analytics.ts`):
  `SocialAnalyticsCollector` has no production caller and
  persists nothing; `aggregateAnalytics` **sums reach across
  networks**, which the charter forbids in reporting. It is
  left untouched for its pre-existing dist-04 test contract,
  with an in-code note that the report path never calls it and
  nothing new may report through it.

## Baseline defects found in the adapters (fixed or fenced)

- **Hard-zero stubs deleted.** Discord and Telegram
  `fetchAnalytics` returned all-zero metrics with empty raw
  payloads — fabricated measurements. Neither platform exposes
  a per-post metrics API to this adapter shape, so the methods
  are removed outright; both networks join the no-adapter
  group and read as unavailable. (Verified: no test referenced
  `fetchAnalytics` outside adapters/contracts/the legacy
  collector.)
- **Aliased and mis-mapped metrics fenced at ingestion.**
  LinkedIn's adapter maps `uniqueImpressionsCount` into both
  impressions and reach — the matrix takes impressions only;
  reach is not a distinct LinkedIn metric. Pinterest mis-maps
  PIN_CLICK → likes and SAVE → shares — the matrix takes only
  IMPRESSION, OUTBOUND_CLICK → clicks, SAVE → saves. Threads
  aliases views into impressions and reach — the matrix takes
  views only. Bluesky/Mastodon return real counts and hard-zero
  the rest — the matrix takes only the real counts. Facebook
  takes impressions, unique-impressions reach, clicks and
  reactions-as-likes (it never requests views/saves/comments/
  shares); Instagram takes impressions, reach, likes,
  comments, shares, saves (never clicks).

## What was built

### Data (migration `20261224_120000_soi09_analytics`, 224-chain)

- `social-metric-snapshots` — one row per (account, post,
  metric, observation): value, `valueKind` (cumulative|delta),
  `dimension` (organic|paid|unknown — every row `unknown`
  until SOI-11; the paid/organic separation exists in the
  data now so nothing is quietly blended later),
  `publishedAt` and `observedAt` as distinct fields,
  window fields, the provider's raw payload, and a unique
  `dedupeKey` (account + remote post/profile + metric +
  observation instant). A stored row always holds a real
  measured value — unavailable is the _absence_ of a row.
  Service-written only (client create/update/delete closed).
- `social-analytics-reports` — saved report configurations
  with their last generated aggregate payload, and the weekly
  summary rows (one per site + ISO week, dedupe-convergent).
  Aggregates only.
- `social-analytics-settings` — one row per site:
  `weeklySummaryEnabled` (default true; an absent row reads
  as enabled — the adopted default) and `xReadCapUsd` (null
  until the owner records a cap).
- All three collections claimed in the social module list in
  `module-registry.ts` and registered in the social payload
  domain in the same delivery (registry golden 274 → 277
  collections, 61 → 63 tasks; Lean unchanged at 86/1/30).
  The migration adds the three tables + FKs + indexes + the
  `payload_locked_documents_rels` columns and both job slugs
  to both jobs enums (SOI-03/SOI-07 precedent). No existing
  collection gains a column, so no verify-upgrade-migration
  sentinel changes; the upgrade gate was still run locally
  and passes. `payload-types.ts` regenerated (purely
  additive, +247 lines).

### Ingestion (`src/modules/social/analytics-ingest.ts`)

- `ANALYTICS_SUPPORT` — the support matrix above, with a
  plain-words note per network. `planAnalyticsPolls` (pure)
  plans only adapter-supported accounts; X is never planned —
  with no cap recorded the skip reason is the Dec 18
  owner-cap rule, with a cap it is the missing adapter. Both
  reasons are data the panel shows, not silence.
- `ingestAccountAnalytics` — resolves the coded adapter
  through `socialProviderFor` with the account's credential
  evidence (verified health + resolvable credentials via
  `credentialsForSocialAccount`); a connection that has not
  earned a live adapter reads as unavailable, never assisted.
  Polls the account's provider-api deliveries only
  (manual-handoff remote IDs are operator-reported and may
  not resolve at the provider), snapshots only matrix
  metrics, and reads the own public profile (followers/posts)
  through SOI-07's registered fetchers when one exists and a
  handle is recorded on the account. Restatement discipline:
  a poll at a new instant writes new rows; re-running the
  same poll converges on the dedupeKey; the read model takes
  the latest observation, so restatements never double-count.
- `sweepDueAnalyticsPolls` — the bounded sweep behind the
  6-hourly job: plan every account, ingest the planned ones,
  report the skips with reasons.

### Report (`src/modules/social/analytics-report.ts`)

- `loadAnalyticsReport` — per site and window: per-network
  platform sections (per-post cells for **all** canonical
  metrics — reported with value + observation instant, or
  unavailable with the reason; per-network totals of latest
  values, reach labeled as a sum of per-post reach, never
  unique people), the care section, the labeled first-party
  section (ACQ-01F summary, never blended), benchmarks, the
  publish-time recommendations, and the site's settings.
  Scope is asserted inside the service, not only at the
  route.
- `computeCareMetrics` (pure, A31) — inbound volume, first
  response, time to resolution, reopen rate, backlog age,
  response rate and SLA compliance, each with numerator,
  denominator, exclusions and sample printed; median and p90
  where the sample supports them; an empty denominator reads
  **insufficient**, a missing SLA policy reads
  **unavailable** — neither is ever a zero. Exclusions are
  counted from the data that exists (deleted items, removed
  items, staff notes) and the report states plainly that spam
  and bot acknowledgments carry no separate flag in the
  source data, while duplicates never become rows because
  the projection dedupes by canonical key. Computed from
  directions, timestamps and audit actions only — **no
  message body is ever read**, so DM content cannot enter
  the report (fail-closed, charter §11).
- `buildPublishTimeRecommendations` (pure, A33) — the
  account's own eligible posts bucketed by local publish
  hour; engagement over the first denominator the network
  reports (impressions, else views, else reach); small
  buckets shrunk toward the account mean (k = 5); buckets
  under 3 posts are labeled insufficient and no pick is made
  from them; sample count, date range, range and confidence
  print with the advice; correlation is labeled, never
  dressed as causal lift.
- Benchmarks — own profiles vs SOI-07 competitor-metrics
  observations, followers/posts only, same metric names on
  both sides; a missing value stays null (unavailable). No
  industry averages exist and none are invented.
- `analyticsReportToCsv` — the same report as the screen,
  same visibility: unavailable cells export empty with their
  reason, reach carries its not-unique-people label, and
  formula-leading cells are hardened as text (the ACQ-01F
  convention).
- Saved reports + `runAnalyticsWeeklySummary` — the summary
  generator follows SOI-07's digest discipline: one durable
  row per site + ISO week, repeated ticks converge; sites
  that turned the summary off are reported as skipped, never
  silently dropped.

### Jobs (`src/modules/social/analytics-tasks.ts`)

- `social-analytics-poll-sweep` — every 6 hours.
- `social-analytics-summary` — Mondays 13:30 UTC.
  Both spread into `socialTasks`, claimed in the module
  registry task list, and added to both jobs enums in the
  migration.

### Surface (route + panel)

- `GET /api/admin/social/analytics` keeps the ACQ-01F
  delivery telemetry and adds the real report per site in
  scope (`reports`, plus `report` when one site is named,
  and the saved-report list). `providerMetrics` now reports
  `reported` when observations exist and stays `unavailable`
  with an honest reason when none do — the pre-SOI-09 "no
  ingestion writer exists" text is gone because it stopped
  being true.
- `POST` actions: `poll-now`, `save-report`, `export-csv`,
  `summary-now`, `settings` — all behind the operator grant
  gate and a per-site scope check. There is no send action.
- `SocialAnalyticsPanel.tsx` mounted in the Social Command
  Center beside the inbox and listening panels: per-network
  sections with their support notes, care measures with
  n/d/sample, the first-party section labeled as such,
  benchmarks, the best-time card (or its insufficient
  verdict), and the settings controls (weekly summary
  toggle, X cap). Unavailable renders as unavailable with
  its reason everywhere.
- `docs/operations/metric-dictionary.md` gains the social
  section: per-network definitions, the null-vs-zero rule,
  the care formulas and the recommendation contract.

### Ratchets

RC4-14 flagged the two new service files and the route's
grown count mid-build; closed in-delivery with hand-justified
baseline entries (`analytics-ingest.ts` overrideAccess: 6;
`analytics-report.ts` overrideAccess: 18; the route entry
updated 4 → 5 with its justification extended) in
`docs/rc4/privileged-call-baseline.json` — never a wholesale
regeneration. The scanner passes; the baseline grew by
exactly the two new entries.

## Verification (local, on the final tree)

- Fresh migrations: PASS (224-chain, every migration recorded
  exactly once, SOI-09 migration applied clean).
- Upgrade migrations: PASS (baseline → current rehearsal,
  zero data loss).
- Format (`prettier --check .`, repo-wide as CI runs it): PASS.
- Lint (`eslint . --max-warnings=0`): PASS.
- Typecheck (4096 MB heap): PASS.
- Regression ratchets (`check:regression`, scanner run
  directly as well): PASS — record self-consistency,
  privileged calls, import cycles, architecture boundaries,
  RC4 ledger all green.
- Unit: **5,326 tests, all passing** (589 files), including
  the 14 new SOI-09 tests (support matrix + planner honesty,
  care fixtures reproducing known median/p90/rate values,
  recommendation shrinkage/insufficiency, CSV null-vs-zero)
  and the updated registry golden (277/63) and payload-domain
  expectations.
- Integration (`tests/integration/soi09-analytics.integration.test.ts`
  on the migrations-built `soi09_release_acceptance` database,
  fake adapter injected through the ingest seam): **8/8 PASS**.
  Covers: matrix-only snapshotting (the fake's views/saves/
  comments are never written); same-poll convergence and
  restatement latest-wins with no double count; X/TikTok
  never planned, X ingest naming the cap rule; care computed
  from timestamps with the planted DM body absent from both
  the report JSON and the CSV; the A32 consented tagged
  signup appearing exactly once in the first-party section
  on two consecutive reads; benchmarks like-for-like with
  the unobserved own profile null; saved report payload;
  weekly summary on-by-default, convergent, and honoring
  the off switch; settings round-trip; scope refusal.
  Neighbor suites re-run on the same database: SOI-08 inbox
  AI-assist 9/9, SOI-07 listening 14/14, ACQ-01F attribution
  4/4 — 27/27 PASS. The full integration suite is CI's, as
  with prior SOI passes.
- No browser spec references the analytics route or panel
  surface (grep over `tests/browser*` in-delivery), so no
  spec expectations needed updating.
- Production build: NOT RUN locally (OOM on this VM — CI is
  the arbiter), named as such.

## Honest gaps

- **No live provider proof.** Ingestion is proven against a
  fake adapter in-process; no real owner key has polled a
  real provider through this surface. Live receipts are
  owner-gated smoke, same as every SOI pass so far.
- **TikTok, X and YouTube have no metrics adapter** — they
  read as unavailable, labeled, never scraped or estimated.
  X reads additionally stay off until the owner records a
  hard cap (Dec 18 ruling); even with a cap, X remains
  unplanned until an adapter honestly exists.
- **Profile (followers/posts) ingestion is narrow by
  construction:** only networks with a registered SOI-07
  public-metrics fetcher (Bluesky, Mastodon today) and only
  when a handle is recorded on the account. Everything else
  stays unavailable rather than guessed.
- **Paid/organic:** every snapshot row is dimension
  `unknown` until SOI-11 (held, optional) can honestly label
  paid data. The separation is enforced in the schema and
  the dictionary; no paid number exists yet to separate.
- The weekly summary is delivered as durable rows + the
  panel (the SOI-07 digest shape); no social notification
  channel exists to push it anywhere else, and none was
  invented.
