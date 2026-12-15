# CSI-04 — Additional native source adapters, automation triggers and recurring digests

**Program:** CSI — Community Sovereignty & Universal Distribution (CSI-00 charter §9 pass map:
"Additional native source adapters, automation triggers and recurring digests").
**Base:** main `d24463fe` (post-#327 CSI slice, post-#330 CSI-05A).
**Branch:** `csi-04-source-adapters-triggers`. Status: built locally; push is the owner's tap.

## What this pass builds

1. **A `group-post` source adapter** on the CSI-01 registry — with the adapter decision the
   CSI-02 pass deferred to this pass, made from substrate evidence (below). The distributable
   unit is a **published room recap**: the only group-content object in the codebase that
   carries an approval act (group moderator / site staff approval at publish), an
   author-written title and body, and a published state.
2. **Automation trigger wiring** for the two trigger types the CSI-00 audit found declared
   but not connected (`published-content`, `community-event`): an active, approved
   automation definition naming a CSI source now actually produces social drafts through
   the CSI-01 enqueue contract, and the operator surface stops reporting these types as
   `not-connected`.
3. **A recurring community digest source** (`community-digest` adapter + window service +
   `social-digest` task): a scheduled roundup of a site's public community activity
   (designated announcements + public forum threads) enqueued as a review-gated social
   draft, with time-zone/DST-correct windows, a cadence frequency cap and deterministic
   deduplication (charter §10 A11).

## The group-post adapter decision (CSI-02 deferral, answered)

Evidence gathered from the substrate before writing the adapter:

- **There is no group-post record.** Groups (`src/modules/community/groups.ts`, raw SQL)
  are membership venues; their content is room chat — messages in conversations bound to
  the group (`room_bindings`) — plus **room recaps**: approval-gated excerpt objects
  (`room_recaps`, `src/modules/community/rooms.ts`) that quote messages by reference,
  require a group moderator or site staff approval, and publish to a destination group or
  site-wide. Raw messages are ordinary member chat; the charter (§4) forbids broadcasting
  them, and they carry no approval act, no title, and no published state.
- **Group content has no public canonical surface.** There is no semantic route kind, no
  public page, and no permalink for a group, a room, a message, or a recap. The
  `room_audience` function gates every group-room read on active group membership (or,
  for public-privacy groups, a site role as a read-only guest); recap reads
  (`getRecap`) likewise require a member viewer in the destination audience. Group
  content is member-audience by construction, on every privacy setting.
- **There is no durable event on group writes.** Group/room writes are raw SQL with no
  outbox emission (contrast the announcement path's `community.announcement.published.v1`).

Decision: register the adapter against the recap, with truthful capabilities and
resolution semantics:

- Capabilities `{ resolve: true, authorize: true, project: false, stableLink: false }` —
  the adapter can resolve and site-bind a recap, but it does **not** claim a
  permitted-public projection or a stable public link, because the substrate offers
  neither.
- Resolution reads the recap by raw SQL (the adapter store is the Payload instance; the
  community domain's `executeDbQuery` leaf is the established raw-SQL path) and reports
  the substrate's truth: `published` from the recap status, moderation `clear` only for a
  published (approved) recap (`blocked` reads as removed), `visibility: 'members'`
  (recap audiences are member sets on every path), `canonicalUrl: ''`.
- The CSI-01 eligibility evaluator therefore refuses every group post today, with named
  reasons (`source-not-public:members`, `missing-canonical-link`) and zero rows written.
  That refusal is the honest state of the substrate, enforced in code and proven by
  tests — not a stub: the adapter, the producer and the withdrawal path are all real,
  and the day a public group/recap landing route with an anonymous-readable projection
  exists, eligibility flips in this one adapter without touching the contract.
- The projection, when it can ever be used, is the recap's own title + author-written
  body only. **Quotes are never projected**: they are references into member chat,
  rendered by `getRecap` only for audience members under history-floor checks;
  copying their text into an external post would leak member content.
- **Producer**: `distributeGroupPost()` (operator-invoked; no durable event exists to
  consume — named gap G-1). **Withdrawal**: `withdrawGroupPostDistribution()` mirrors
  the announcement path over provenance-matched drafts (cancels unsent variants/queue
  items, spares published receipts, leaves manual handoffs to the operator); today it is
  a correct no-op because no draft can exist, and it is tested against seeded
  provenance drafts so the machinery is proven, not assumed.
- No `distribute` designation flag was added to `room_recaps`: a flag whose only effect
  would be a guaranteed refusal is ceremony. Designation parity with
  `discussions.announcement` belongs with the public-surface work that makes it
  meaningful (gap G-2).

### Named gaps (not silently skipped)

- **G-1 · No durable group event.** Group/room writes emit no outbox row, so there is no
  producer trigger and no drain/recovery path for group posts; distribution is
  operator-invoked only. Closing this means an outbox write in the raw-SQL group/room
  write paths — a community-substrate change, deliberately not smuggled into this pass.
- **G-2 · No public group surface.** No canonical URL or anonymous-readable projection
  exists for groups/recaps, so group-post distribution is structurally refused until a
  public landing route (a community/SITE surface build) exists. The adapter is the
  single place that changes when it lands.
- **G-3 · Standing remains advisory** (audit C-3): eligibility uses publication,
  visibility and moderation state exactly as CSI-01/02 do; per-site standing is not an
  enqueue gate until the owner's enforcement call.

## Automation trigger wiring

The audience automation engine (`triggerAutomations`) is subscriber-shaped: every run
needs a consented subscriber subject and its actions are audience actions
(send-approved-message, tags, lists). It declines `published-content` / `community-event`
by design ("a trigger name in the editor's vocabulary is not a connected domain
source"), and this pass does not change that: forcing social distribution through a
fake subscriber subject would be dishonest. Instead, the two trigger types are wired
where their events actually live — into the CSI-01 enqueue contract:

- **Rule model.** A distribution rule is an `automation-definitions` row whose trigger
  names the event and the CSI source: `{ type: 'published-content', sourceType }` or
  `{ type: 'community-event', event | sourceType, … }`. The social runner
  (`src/modules/social/distribution-triggers.ts`) applies the executor's own
  discipline: the definition must be `active`, and unless `requiresApproval` is false
  it must carry an `approvedAt`. A rule with neither `sourceType` nor `event` matches
  nothing. (The definition's audience `actions` array is schema-required but is not
  the mechanism for these trigger types in either engine — the audience executor
  declines them and the social runner reads the trigger only. Recorded here so the
  awkwardness is explicit, not discovered.)
- **`published-content` source**: the `content` collection's `afterChange` hook gains a
  block in the established federation-delivery pattern (dynamic import, failure
  swallowed so a distribution failure can never fail the content change): when the
  document is published, `runPublishedContentTrigger()` checks for a matching rule and
  enqueues the article through CSI-01. No rule → nothing happens (charter §4: default
  external distribution is OFF). Enqueue is idempotent per revision, so hook replays
  converge; a new content revision under an active rule is a new draft at
  `requiresReview`, never an approval. The hook passes its request into the runner
  (`storeWithReq`): the enqueue's eligibility re-read must see the still-uncommitted
  document, and the draft then commits — or rolls back — atomically with the
  publication. (Found by the CSI-04 integration suite: without the request binding,
  the hook firing silently refuses because the source row is invisible outside the
  transaction.)
- **`community-event` source**: `publishCommunityAnnouncement()` now consults the rules
  when the caller did not pass an explicit `distribute` choice: an active, approved
  `community-event` rule for the announcement event runs the existing producer against
  the durable event. Explicit `distribute: false` still means never; explicit
  `distribute: {...}` still means now. With no rule configured, CSI-02 behavior is
  byte-identical (the CSI-02 suites prove it).
- **Operator surface**: `automationSourceStatus()` learns both shapes — a
  `published-content` definition naming a source reports `content-connected`, a
  `community-event` definition naming an event or source reports
  `community-connected`, through the same not-active / approval-required ladder as the
  existing sources, with copy that names social distribution (never email).

### Trigger wiring map

| Trigger                    | Event source                                    | Runner                                                           | Gate before any row                                                                      |
| -------------------------- | ----------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `published-content`        | `content` afterChange (published)               | `runPublishedContentTrigger`                                     | active + approved rule naming the source type; CSI-01 eligibility recheck inside enqueue |
| `community-event`          | announcement publication (durable outbox event) | rule check in `publishCommunityAnnouncement` → existing producer | same rule discipline + the durable event must exist (producer refuses without it)        |
| `community-event` (digest) | `social-digest` task tick                       | `runCommunityDigestTriggers`                                     | active + approved digest rule; window + cadence from the rule                            |

## Recurring digests

- **Adapter** (`community-digest` in the registry): the source is a closed activity
  window, addressed by a self-describing source id `digest:<startISO>..<endISO>`
  computed by the service in the rule's time zone. Resolution aggregates the site's
  forum discussions created in the window and keeps only items that pass the
  announcement adapter's own discipline (published, exactly public, moderation-clear,
  retained, stable canonical path, published first post): designated announcements are
  listed as announcements, other public threads as discussion highlights carrying
  **title + link only** (member thread bodies are not projected; the digest draft
  itself passes operator review before anything can post — that review is the
  charter's "approved highlights" act).
- **Projection**: a bounded roundup (at most 10 announcements + 10 discussions, with
  total counts) linking to the forums index (`/forums`, a real public route). An empty
  window is not eligible (`empty-projection` via unpublished) — no empty digest drafts.
- **Revision** is a digest of the included items' ids + content digests: the same
  window with the same contents re-enqueues to the same intent (dedup, A07/A11); any
  change is a new intent.
- **Windows (A11)**: `digestWindowFor(cadence, timeZone, at)` returns the most recent
  _closed_ window — daily (yesterday, local) or weekly (last ISO week, local) —
  computed with `Intl` zone math, so a window spanning a DST transition is correctly
  167/169 hours, never a fixed 168. The cadence is the frequency cap: at most one
  digest intent per window per site can exist, enforced by the deterministic intent
  key, not by a counter that can drift.
- **Task**: `social-digest` (Payload jobs, hourly schedule) runs
  `runCommunityDigestTriggers()`: every active + approved digest rule
  (`community-event` / `community-digest`) enqueues its current closed window.
  Repeated ticks converge on the same intent and create nothing.

## Ratchets

Run during the build, not after (the #326 lesson). Entries added by hand with
justifications, in the same commit; no baseline was regenerated wholesale:

- `docs/rc4/privileged-call-baseline.json` — three hand-written entries plus one
  count raise, each with its justification in the ledger:
  - NEW `src/modules/social/digest.ts`, `overrideAccess` ×1 — the digest runner's
    cross-site read of `automation-definitions` in the scheduled-task context.
  - NEW `src/modules/social/distribution-triggers.ts`, `overrideAccess` ×1 — the
    distribution-rule lookup (one status-filtered read for the claimed site).
  - NEW `src/modules/social/group-post-distribution.ts`, `overrideAccess` ×6 — the
    withdrawal mirror over drafts/variants/queue items (producer half writes
    nothing itself; it calls the CSI-01 enqueue service).
  - `src/modules/social/source-adapters.ts` count 3 → 5 — the community-digest
    adapter's two read-only calls (window discussions + first posts); the
    justification records that the group-post adapter adds none (raw SQL via
    `executeDbQuery`).
- Architecture-boundary and import-cycle ratchets — **no new baseline entries**:
  every new cross-domain edge lands on a domain-root public surface (the
  community `db-query` leaf, the social domain root from the community
  announcements service and the Publishing hook's dynamic import).
- `npm run check:regression` — PASS on the final tree (privileged-call,
  architecture-boundary and rc4-ledger ratchets green; presentation-bundles
  ratchet skips locally by design — no `.next` tree; CI arbitrates).
- Registry fixtures for the new `social-digest` task (module-registry golden +
  counts, payload-domains list, module-registry tasks list) updated in the CSI-05A
  pattern: the golden diff is exactly the one slug insertion per profile.

## Tests

- **New unit suites (26 tests)**:
  - `tests/unit/csi04-group-post-source.test.ts` (8) — adapter resolution
    truth (members visibility, no link, moderation mapping), eligibility
    refusal with named reasons and zero rows, withdrawal over seeded
    provenance drafts.
  - `tests/unit/csi04-distribution-triggers.test.ts` (10) — rule discipline
    (active + approved, source/event matching, nameless rule matches
    nothing), published-content and community-event runners against the
    fake store, request-bound store (`storeWithReq`) injection,
    `automationSourceStatus` connected/not-connected shapes.
  - `tests/unit/csi04-community-digest.test.ts` (8) — window math incl.
    DST proofs (Chicago spring-forward week = 167 h, its Sunday = 23 h),
    window aggregation discipline, empty-window refusal, revision dedup.
- **Full unit suite**: 551 files, **4,939/4,939 passed** on the final tree
  (includes the updated CSI-01 registry expectation, module-registry
  counts 247/2/53 and the payload-domains task list).
- **Integration** (`tests/integration/csi04-triggers-digest.integration.test.ts`,
  4/4 on a disposable `csi04_release_acceptance` database, full migration
  chain applied): the published-content hook fires end-to-end only under
  a rule (no rule → no draft; rule → hook-enqueued draft for a new
  publish, runner-enqueued draft for an earlier one); the community-event
  rule fires through the real announcement path while the CSI-02 default
  and explicit `distribute: false` hold; the digest runner enqueues
  exactly one draft for the closed window and a re-tick creates nothing;
  a real `room_recaps` row is refused with the named reasons and zero
  social rows. The CSI-01 and CSI-02 integration suites (9/9) were
  re-run on the same database against this tree — no regression.
- **Typecheck** (4 GB heap): clean. **Lint** on all touched files:
  clean. **Format**: `prettier --check` clean on all touched files.
  No local production build (CI arbitrates after the owner's push tap).

## Non-goals

- No poll, event/booking, product or milestone source adapters (the charter's wider
  source table stays future passes; milestones do not exist in the substrate at all —
  audit §4).
- No changes to the audience executor, no email/SMS actions for these triggers, no new
  scheduler/queue/worker, no auto-approval anywhere.
- No public group landing route (G-2) and no outbox writes in group/room raw-SQL paths
  (G-1) — both named, neither smuggled.

## CI failure and fix (Dec 15, 2026)

PR #331's first CI run failed at `verify:release [integration]` (run
49587379834): `rc415-jobs-webhooks-faults` and `rc1-cart-worker-schema`
hit PostgreSQL 22P02 (`enum_in`) — a `payload_jobs` query filtering
`task_slug` over the full registered slug list, which includes CSI-04's
new `social-digest`, against a database whose
`enum_payload_jobs_task_slug` did not contain that value.

**Cause:** CSI-04 registered the `social-digest` job task in code but
shipped no migration extending the jobs task-slug enums — the exact
step CSI-05A had needed its `csi05a_jobs_task_slug` migration for
(`migration-import-run`). Local integration never caught it because the
suites that ran locally were not the ones exercising the full slug
list against a migrations-built database; CI's gauntlet builds its
integration database from migrations only.

**Reproduction (before the fix):** on a fresh migrations-only database
(205 migrations from empty + fixture seed), both convicted files failed
— rc415 with the verbatim 22P02 on `"social-digest"`, and
rc1-cart-worker-schema with `enum_payload_jobs_task_slug missing
registered tasks: [ 'social-digest' ]`.

**Fix:** migration `20261215_140000_csi04_jobs_task_slug`, authored to
the `csi05a_jobs_task_slug` pattern (additive `ALTER TYPE … ADD VALUE
IF NOT EXISTS`, down() throws): adds `'social-digest'` to both
`enum_payload_jobs_task_slug` and `enum_payload_jobs_log_task_slug`,
registered at the tail of `src/migrations/index.ts`.

**Re-verification (migrations-only database unless noted):** fresh
`payload migrate` from empty applies 206/206, exit 0; the two convicted
files pass 10/10; CSI-04 integration 4/4, CSI-01 5/5 + CSI-02 4/4,
CSI-03 7/7; `check:regression` PASS (no new ratchet entries needed);
full unit suite 551 files, 4,939/4,939; typecheck, lint, and
repo-wide `format:check` clean. (One mid-verification VM replacement
killed the first unit-suite attempt; the suite was re-run to a real
completion afterward — the counts above are from the completed run.)
