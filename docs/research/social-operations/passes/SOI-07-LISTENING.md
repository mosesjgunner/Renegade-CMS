# SOI-07 — Social listening, streams, brand and reputation

Built 2026-12-22 on fresh main `8708d895` (SOI-06 #375 merged,
union-verified whole), branch `soi-07-listening`. Pre-clear
adopted by Matthew on 2026-12-22
(`~/workspace/proactivity/soi07-preclear-2026-12-21/`) WITH his
sharpening, in his words: **"It should listen to the best of our
current ability."** Charter: SOI-00 §7 SOI-07; acceptance
A23–A26.

The sharpening governed the build: coverage is maximal within
honest means — every legitimate channel that exists was built
rather than held back — and the pre-clear's limits were kept as
honesty rules, not capability limits (no scrapers, no grey
bridges, no fake whole-internet claim, no observation ever
becoming an unsolicited DM).

## Audit first — what already existed and was NOT rebuilt

- **SOI-02 inbound runtime**: webhook/poll ingestion, the two
  dedupe layers (envelope key + canonical object), participants,
  conversations, interaction items, sync checkpoints with quota
  state and honest coverage timestamps. Owned-mentions listening
  rides this projection; nothing in it was modified.
- **SOI-02 capability snapshot** (`inbound-capabilities.ts`):
  documented ∩ granted ∩ operator-permitted ∩ policy ∩ budget,
  per account per action, with safe failure reasons. SOI-07
  gates every account-scoped channel on it and reuses its
  reasons as the coverage labels.
- **SOI-04 Google reviews**: already inbound as the
  `google-business` review channel; they live in the inbox as
  replyable conversations. SOI-07 integrates by reference (the
  capability table documents the channel) rather than rebuilding
  a second reviews path.
- **§9 spend ledger** (`social-api-spend`, SOI-13A/WhatsApp):
  reserve/settle/waive under unique intent keys. Metered
  listening reuses it unchanged (`actionCategory: 'search'`).
- **SOI-13A saved queries** (`social-saved-queries`): the
  operator-launcher definitions stay as they are; SOI-07 streams
  are the live-listening family beside them, not a replacement.
- **safeFetch** (core external boundary): size, redirect,
  timeout, SSRF discipline. RSS rides it with the charter caps.
- **Jobs runtime**: the listening tasks register beside the
  inbound tasks in the social domain, same shapes.

## What was built

### Data (migration `20261222_120000_soi07_listening`, 222-chain)

Three new collections, all claimed by the social module in
`module-registry.ts` in the same delivery (Lean registers none
of them; registry golden 270→273 collections, tasks 58→61):

- `social-listening-streams` — saved, source-scoped queries:
  kind, bounded query (json), source config, status
  (active/paused/silenced/disabled), cadence with a 15-minute
  floor, `lastStatus` (`never|ok|no-results|unavailable|
cost-blocked|error`), coverage note, alert config, optional
  per-stream monthly cost cap.
- `social-listening-observations` — deduped things a stream
  saw: per-stream unique `dedupeKey` (provider ID, else
  canonical-URL hash), cross-stream `clusterKey`, sanitized
  public body excerpt, source link, heuristic sentiment +
  confidence, public metrics (competitor snapshots), evidence
  level, and the replyable/inbox-item link. Service-written
  only (create/update/delete closed at the collection).
- `social-listening-alerts` — durable alert + digest rows, one
  per stream + kind + window via unique `dedupeKey`, with
  `delivered|suppressed|silenced` as visible states.

The three listening job slugs (`social-listening-sync`,
`social-listening-sync-sweep`, `social-listening-digest`) join
both jobs enums in the same migration (SOI-03 precedent). No
baseline collection gains a column, so no
verify-upgrade-migration sentinel change was needed; the upgrade
gate ran green over the new tables.

### Service (`src/modules/social/listening.ts`)

- **Bounded query discipline**: plain terms, quoted phrases,
  accounts, hashtags, exclusions, language; count/length caps;
  operator syntax refused at save time, never silently
  rewritten.
- **Channel registry + production fetchers** (maximal honest
  coverage): Bluesky search (documented public searchPosts),
  Mastodon search (documented v2 search on the account's own
  instance), X recent-search (documented, pay-per-use — reached
  only behind the cost gate), Bluesky + Mastodon public-metrics
  reads, RSS/Atom through safeFetch (512 KB, 3 redirects),
  owned mentions from the SOI-02 projection, first-party
  community aggregates. A network with no documented surface
  (e.g. Threads search) reports `unavailable` with the reason —
  it is never scraped into compliance.
- **Sync engine** (`syncListeningStream`): capability gate
  first (the SOI-02 snapshot decides; its safe failure reason
  becomes the recorded note), then the channel, then deduped
  writes, storage-cap pruning (5,000/stream, oldest first),
  anomaly evaluation, and the outcome recorded on the stream —
  `no-results` distinct from `unavailable` from `cost-blocked`
  from `error`, always (A23). Paused/disabled streams are
  skipped without touching their recorded state.
- **Cost gate (A26)**: X listening requires a recorded hard cap
  (account transport budget and/or per-stream cap; the lower
  governs). No cap → `cost-blocked`, nothing fetched, nothing
  spent. With a cap: month-to-date committed spend is checked,
  the sync reserves its estimate under a unique intent key
  before the provider call, settles at actual reads × $0.005
  on success, waives on failure, and a cap-exceeding sync
  records a `cost-cap` alert.
- **Dedupe and clustering (A24)**: per-stream dedupe by
  provider/source ID or canonical-URL hash (tracking parameters
  and fragments stripped); the same item seen by several
  streams shares one `clusterKey`, so cross-posts never inflate
  volume. Private interaction items are excluded by a
  visibility filter at the query — private content never
  enters listening.
- **Sentiment**: deterministic local lexicon heuristic. Label
  ships with confidence; below the floor the answer is
  `unknown`. No external model sees listening content.
- **Alerts (A25)**: durable caps — an alert past the stream's
  daily cap is recorded `suppressed`, on a silenced stream
  `silenced`, never silently dropped; unavailable/error alerts
  dedupe per stream per day. Volume anomalies require ≥ the
  configured baseline days (default 7) of daily counts and a
  spike past max(mean × multiplier, mean + 3) with an absolute
  floor; sparse baselines stay quiet.
- **Weekly digest**: one digest row per stream per ISO week
  (dedupeKey-convergent), composed from the week's observations
  (counts, sentiment split) and delivered alerts.
- **X notification-email candidate**: parser + operator
  ingestion. Sender allowlist per stream decides; anything else
  is refused unopened. Every row it produces is
  `unverified-candidate`. The stream's own sync honestly
  reports `unavailable` (no mailbox is wired) rather than
  pretending to poll.
- **Licensed-data connector**: contract/interface only
  (`LicensedListeningConnector` — attribution, entitlements,
  per-query ledger costs, storage restrictions, revocation).
  No vendor, no purchase; the stream kind reports
  `unavailable` with that reason.
- **Promotion is a link, never a send**: an observation joins
  the inbox only by pointing at the interaction item that
  already lives there (owned mentions). Everything else is
  refused in plain words. Listening creates no conversation,
  no DM, no outbound action of any kind.
- **Coverage dashboard** (`getListeningCoverage`): per-stream
  source, query window state, last sync, retrieval status,
  rate/cost state and the honest coverage note.

### Jobs (`listening-tasks.ts`)

`social-listening-sync` (one stream, per-stream concurrency
key), `social-listening-sync-sweep` (every 15 minutes; queues
due active streams most-overdue first, bounded at 20),
`social-listening-digest` (Mondays 13:00 UTC).

### Surface

- Route `/api/admin/social/listening` — grant-scoped GET
  (streams + coverage + per-stream observations/alerts) and
  POST actions (create/update stream, sync-now, ingest X
  email, promote). No send action exists.
- `SocialListeningPanel` in the Social Command Center under
  the inbox: stream cards with coverage labels and the
  distinct status chips, sync/pause/silence controls,
  observations with source links and the inbox link for
  replyable mentions. Fails soft; all changes additive.

## Per-network channel inventory (honest coverage)

| Channel                                | Built                             | Coverage label                                                                       |
| -------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------ |
| Owned mentions (all inbound networks)  | Rides SOI-02 projection           | Exactly what the account's inbound grants/transports delivered                       |
| Bluesky search                         | Documented searchPosts fetcher    | Scoped, partial index — not whole-internet                                           |
| Mastodon search                        | Documented v2 search fetcher      | Instance-dependent, partial index                                                    |
| X search                               | Documented recent-search fetcher  | Pay-per-use; OFF until owner cap recorded; cost-blocked is a first-class state       |
| X notification email                   | Parser + operator ingestion       | UNVERIFIED CANDIDATE until live proof                                                |
| RSS/Atom                               | safeFetch poller + bounded parser | Exactly what the feed publishes                                                      |
| Competitor metrics (Bluesky, Mastodon) | Public profile reads              | Public numbers only; no identities                                                   |
| Community trends                       | First-party aggregate             | Counts only; private content excluded at the query                                   |
| Google reviews                         | Already in via SOI-04             | Integrated by reference, not rebuilt                                                 |
| TikTok                                 | None                              | Assisted-only per the standing ruling — no listening surface claimed                 |
| Threads / LinkedIn / Meta search       | None registered                   | No documented listening search surface — streams report `unavailable`, never scraped |
| Licensed data                          | Contract only                     | No vendor selected or purchased                                                      |

## Verification

Local gauntlet (everything except the production build and
the browser gate, which are CI's by standing rule), run
2026-12-22 on this branch:

- **Fresh migrations: PASS** — the 222-migration chain builds
  clean, including `20261222_120000_soi07_listening`.
- **Upgrade migrations: PASS** — baseline → current rehearsal,
  zero data loss; no baseline collection gained a column, so
  no sentinel conversion was owed.
- **Format: PASS** repo-wide; **lint: PASS** repo-wide
  (`--max-warnings=0`). The two files touched by the late
  gate-order fix (below) were re-linted and re-formatted
  individually, green.
- **Typecheck: PASS** (full run, after the fix).
- **Unit: 5,278 / 5,278** (584 files), including the 17 new
  SOI-07 unit tests, the module-registry golden (273
  collections / 61 tasks; Lean 86/1/30 unchanged), the
  payload-domains expectations, and the boundary /
  import-cycle / privileged-call ratchets. The privileged-call
  baseline gained exactly two hand-justified entries in this
  delivery (listening route `adminRoute` 1; `listening.ts`
  `overrideAccess` 38; +12 lines, no wholesale regeneration).
  After the gate-order fix, the SOI-07 unit file and the
  privileged-call ratchet were re-run green (22/22).
- **Integration: 89 / 89 across 13 files** on a fresh
  migrations-built DB — SOI-07's own 14 (stream validation,
  licensed-unavailable, owned mentions public-only with dedupe
  convergence and promotion, cross-stream cluster sharing,
  no-results vs unavailable, RSS through the fetch seam, X
  cost-blocked with zero spend, X capped reserve/settle at
  actual reads × $0.005, alert cap/silence states, digest
  convergence, X-email allowlist, competitor metrics,
  community trends, paused-stream skip) plus the SOI-02…06,
  SOI-13A, WhatsApp, rc316 (6/6) and social neighbor suites.

One real bug was caught by the X cost-gate tests and fixed in
this delivery: the SOI-02 capability snapshot already
policy-blocks X search when no budget cap is recorded, so
checking capability first folded the no-cap state into
`unavailable`. The cost gate now runs first for metered
networks (the reserve still happens only after the capability
gate passes), keeping `cost-blocked` the distinct, actionable
state A26 names.

## Honest gaps

- **No live provider proof** — owner-gated, as with every SOI
  pass. The Bluesky/Mastodon/X fetchers are code-complete
  against the documented APIs and are exercised in harness by
  registered fakes; no live account has run them.
- **X notification-email route is unverified** by construction:
  rows are labeled `unverified-candidate`, and no mailbox
  ingestion is wired — an operator forwards/pastes a
  notification email through the route. A live X account must
  prove the route before its standing changes.
- **Digest delivery** is the durable digest row + panel (the
  operator surface that exists today). No operator email/push
  notification channel exists for social yet, so the digest
  does not claim one.
- **Anomaly detection** is proven at the pure-function level
  and for sparse-baseline silence in integration; a live
  multi-week baseline proving a fired anomaly end-to-end needs
  either time or a seeded history fixture (createdAt cannot be
  backdated through the local API).
- **Team/agency furniture**: watchlists are per-stream alert
  config today; multi-brand views ride the existing team-mode
  surfaces when a site enables them — nothing team-shaped is
  shown to a solo creator.
- Production build and the browser gate are CI's (standing
  rule); no UI text or routes were renamed or removed — the
  panel and its testid are additive.
