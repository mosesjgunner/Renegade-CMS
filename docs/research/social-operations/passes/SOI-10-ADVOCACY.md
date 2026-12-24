# SOI-10 — Advocacy and audience sovereignty bridge

Built 2026-12-24 on fresh main `5e0eaef9` (SP-12C #380 and
SOI-09 #381 merged), branch `soi-10-advocacy`. Charter:
SOI-00 §8 SOI-10; acceptance A34–A35. Plain-words scope: give
staff and members who WANT to help a shelf of approved public
things they can share in their own words, with links that
point home; let an operator answering a question out on a
network hand the person a relevant page on the site itself,
where joining and consent happen in the site's own flow —
never in the reply; and count all of it honestly, so a share
is a share, a visit is a visit, and a conversion is only what
the site's own trusted records prove.

## Audit first — what already existed and was NOT rebuilt

- **ACQ-01 member-powered sharing + the acquisition contract**
  (`src/modules/social/acquisition.ts`): goal kinds, first-party
  destination types and campaign keys already exist. SOI-10
  items reference campaigns; nothing here re-models them.
- **ACQ-01C tracked links** (`tracked-links.ts`): opaque
  `trk_…` keys, safe same-site validation, human-visit counting
  (no bots, no prefetch, HEAD never counts), site-scoped
  resolution. Every advocacy and handoff link is minted through
  `createTrackedLink` — no second link engine.
- **ACQ-01F attribution** (`loadAcquisitionReport`): the
  conversion / member-activation report embeds its summary
  as-is, labeled first-party. A recorded share is never fed
  into it as a conversion.
- **Identity, consent, registration**: members/users and the
  native signup/consent flows are untouched. Advocacy names a
  participant by first-party type + id only; enrolling connects
  no external account, and a handoff records no consent — the
  native flow earns it.
- **The SOI-05 inbox**: handoffs reference the existing
  `social-conversations` rows; no conversation content is copied
  into advocacy records.
- **Notifications/follow-up**: existing automation is the
  channel for opted-in follow-up. This pass adds no job and
  sends nothing — least of all external-platform DMs, which the
  charter forbids here.

## What was built

### Data (migration `20261224_130000_soi10_advocacy`, 225-chain)

Five new collections, all claimed in the social module list in
`module-registry.ts` and registered in the social payload
domain in the same delivery (registry golden 277 → 282
collections, tasks unchanged at 63; Lean unchanged at 86/1/30).
The migration adds the five tables + FKs + indexes + the
`payload_locked_documents_rels` columns. No new payload_jobs
task slug ships (the report is computed on read), so no
jobs-enum change was needed. No existing collection gains a
column, so no verify-upgrade-migration sentinel changes; the
upgrade gate was still run locally and passes.
`payload-types.ts` regenerated (purely additive, +333 lines).

- `social-advocacy-items` — the library: title, summary,
  `destinationKind` (content/event/product/support/faq/
  community/onboarding), `destinationPath` (same-site),
  optional ACQ campaign, `status` (draft/approved/archived),
  `visibility` (public/members-only), suggested `shareText` and
  editable `variants` (JSON `{label, text}` list). Operator
  managed through the normal grant access.
- `social-advocacy-enrollments` — one row per (site,
  participant type, participant id), unique-indexed. Status
  opted-in/opted-out with timestamps. Service-written only.
  No quota, leaderboard or incentive field exists by design.
- `social-advocacy-shares` — one row per recorded share: item,
  enrollment, the ACQ-01C tracked link + key, method
  (manual-copy/native-share), the variant used and the
  advocate's actual wording. There is deliberately **no
  delivery or conversion field** — a row proves the advocate
  took the share card, nothing more. Service-written only.
- `social-advocacy-handoffs` — one row per offer: optional
  conversation + item, destination kind/path, tracked link,
  status (offered/initiated/participated), `marketingConsent`
  (always false — see below), and the explicit contact-link
  pair. Service-written only.
- `social-advocacy-settings` — one row per site: `enabled`
  (default false; an absent row reads as disabled — the program
  starts only on an explicit owner act), staff/member advocate
  toggles. No tier gates.

### Service (`src/modules/social/advocacy.ts`)

- Pure guards: `evaluateItemShareability` (approved + public +
  eligible kind + safe same-site path, named refusal reasons),
  `evaluateShareEligibility` (program on + participant type on
  - LIVE opted-in enrollment — opt-out is a status the check
    reads at share time, so it is immediate; there is no quota
    input), `buildShareCard` (card built from the item's stored
    path only, advocacy UTM tagging, the advocate's variant or
    their own edit), `handoffConsentShape` (forces
    `marketingConsent: false` whatever the caller passes; keeps
    contact linking only as the explicit consent + linked-id
    pair).
- Operations, all scope-asserted inside the service:
  settings get/update; library list with per-item shareability
  verdicts; `optInAdvocate` / `optOutAdvocate`;
  `recordAdvocacyShare` (re-evaluates eligibility live, mints
  the tracked link via ACQ-01C channel `advocacy`);
  `offerAdvocacyHandoff` (operator-chosen eligible destination —
  a shareable item's stored destination or a safe same-site
  path; external URLs refused); `markHandoffInitiated`
  (refuses until the handoff's tracked link has a real
  countable human visit — the visitor initiates, not the
  operator); `recordHandoffParticipation` (stage + explicit
  contact-link shape, marketing consent still false);
  `loadAdvocacyReport` (enrollment counts, recorded shares
  with their not-a-delivery note, tracked visits joined from
  the ACQ-01C counters — `null`/unavailable when no links
  exist, never an invented zero — handoff stage counts, and
  the ACQ-01F first-party summary embedded and labeled; no
  per-person rows are produced, so no leaderboard exists to
  render).

### Surface (route + panel)

- `GET/POST /api/admin/social/advocacy` behind the operator
  grant gate + per-site scope check. Actions: settings,
  opt-in, opt-out, record-share, handoff-offer,
  handoff-initiated, handoff-participation. There is no
  send-to-platform action and no external-DM action.
- `SocialAdvocacyPanel.tsx` mounted in the Social Command
  Center under the analytics panel: program + participant
  toggles, the library with shareable / not-shareable reasons
  printed, and the report with its honesty labels (recorded ≠
  delivered, handoffs never consent anyone to marketing).

### Ratchets

RC4-14 flagged the two new files mid-build; closed in-delivery
with hand-justified baseline entries (`advocacy.ts`
overrideAccess: 20; the advocacy route adminRoute: 1) in
`docs/rc4/privileged-call-baseline.json` (+12 lines, surgical —
never a wholesale regeneration). The scanner itself passes.

## Verification (local, on the final tree)

- Fresh migrations: PASS (225-chain, every migration recorded
  exactly once, SOI-10 migration applied clean) on the
  migrations-built `soi10_release_acceptance` database.
- Seed (`ALLOW_FIXTURE_SEED=true`): PASS.
- Upgrade migrations: PASS (baseline → current rehearsal,
  zero data loss).
- Format (`prettier --check .`, repo-wide as CI runs it): PASS.
- Lint (`eslint . --max-warnings=0`): PASS.
- Typecheck (4096 MB heap): PASS.
- Regression ratchets (`check:regression`, scanner run
  directly as well): PASS — record self-consistency,
  privileged calls, import cycles, architecture boundaries,
  RC4 ledger all green.
- Unit: **5,357 tests, all passing** (591 files), including
  the 13 new SOI-10 guard tests (shareability refusals,
  opt-out immediacy, share-card construction, handoff consent
  shape, settings defaults) and the updated registry golden
  (282/63) and payload-domain expectations.
- Integration (`tests/integration/soi10-advocacy.integration.test.ts`
  on the migrations-built `soi10_release_acceptance` database):
  **13/13 PASS**. Covers: program off until enabled (opt-in
  refused with no settings row); approved+public share recorded
  with an ACQ-01C `trk_` link; draft / members-only /
  external-destination items refused; opt-out refusing the very
  next share and re-opt-in restoring it; the anonymous journey
  (unknown key = plain not-found, destination needs no link;
  the share link resolving and counting a human visit, not a
  bot); the A35 handoff from a real inbox conversation —
  offered with `marketingConsent` false, external destination
  refused, initiation refused before a real visit, advancing
  on the visitor's own visit, participation recording the
  explicit contact-link pair while STILL writing
  `marketingConsent` false against a caller passing true; the
  report (shares recorded = 1, tracked visits = 2, handoffs
  1/1/1, and the ACQ-01F first-party conversion total = 0 —
  a share manufactured no conversion); foreign-scope refusal.
  Neighbor suites re-run on the same database: SOI-09
  analytics, SOI-08 AI-assist, ACQ-01C tracked links, ACQ-01F
  attribution — 29/29 PASS. The full integration suite is
  CI's, as with prior SOI passes.
- No browser spec references the advocacy route or panel
  surface (grep over `tests/browser*` in-delivery), so no spec
  expectations needed updating.
- Production build: NOT RUN locally (OOM on this VM — CI is
  the arbiter), named as such. Boot smoke likewise runs in
  CI's clean-clone verification, not locally.

## Honest gaps

- **No live provider proof.** Nothing here talks to a live
  network at all by design — advocates share on their own
  accounts through manual copy or the native share sheet, and
  Renegade never posts for them. Harness evidence only,
  labeled as such.
- **Handoff participation is recorded, not auto-detected.**
  The `participated` stage is written when the operator
  records that the visitor completed the native flow (with the
  explicit contact-link shape); the trusted conversion itself
  is evidenced independently by the ACQ-01F events the report
  embeds. Auto-joining a handoff to a specific signup would
  need identity correlation the charter forbids without
  consent, so it is not built.
- **Support/FAQ landing content** is delivered as library
  items of kind support/faq pointing at existing site pages —
  reusable across inbox replies and handoffs. Authoring new
  landing pages is the websites lane's work, not this pass.
- **Follow-up notifications** ride the existing automation /
  notification services for opted-in participants; this pass
  adds no new notification channel and no external-platform
  DM path.
