# ACQ-01D — Placement Strategy

Status: **BUILT, verified locally, RECOMPOSED onto fresh main,
one local commit. NOT pushed.** Pushes and merges remain
Matthew's taps.

- Branch: `acq-01d-placement-strategy-v2`
- Base: fresh main `c74c5ae4` — the merge of PR #341 (ACQ-01C).
  Post-merge verification of #341: merged main's tree is
  byte-identical to C's delivered tree `752050fb`; the delta from
  base `76bc19f3` is exactly C's 21 files (+2858/−5). EXACT.
- Recomposition: D was originally built stacked on C's commit
  `5913bd60` (branch `acq-01d-placement-strategy`, commit
  `ad729bbf`). Per the proven rule it was recomposed via this
  **fresh branch** off fresh main (the in-place route is proven
  dead — Dec 16 #336 lesson): D's delta cherry-picked onto
  `c74c5ae4` with zero conflicts, and the recomposed tree before
  this pass-file update was byte-identical to the stacked tree
  `e2bd1e09` — expected, since merged main's tree equals the
  stacked base's tree.
- Migration: **none.** No schema, enum, or collection change — the
  ACQ-01A fields (`placement`, `placementEvidenceAt` on
  `social-network-variants`) carry everything. No baseline-era
  collection gained columns, so no `verify-upgrade-migration.ts`
  sentinel change is owed.

## What was built

### The assessor — `src/modules/social/placement.ts` (new)

`assessPlacement({ network, capabilities, account, hubPublished,
format?, destinationUrl? })` is a pure, deterministic function that
answers, per variant on per account: how does a person actually
reach the first-party destination from this post, and what proves
it? A placement is `supported` only on evidence, strongest first:

1. **adapter-contract** — the destination adapter's OWN capability
   contract in the CSI-01 registry (`linkCards`, `postTypes`).
2. **account-declared** — the account record's provider-declared
   capabilities (`social-accounts.capabilities`) assert the
   account-level feature (`profileLink`, `descriptionLinks`).
   Absent means **not evidenced** — eligibility is never inferred
   from the network.
3. **site-resource** — a published, public link hub exists
   (ACQ-01C `loadPublishedHub`) for `bio-hub`.
4. **operator-assisted** — a documented platform feature the
   operator performs by hand (YouTube related-video setup, the
   manual-instructions floor). Its exercise is operator-reported,
   never API-confirmed, and the assessment says so.

Every assessment carries the basis lines (the evidence), the
reasons for any downgrade, and **exact operator instructions** for
the placement + destination (`placementInstructions`, charter §7:
the handoff package carries the exact needed placement and the
destination). The persisted claim is exactly the ACQ-01A pair —
`placement` + `placementEvidenceAt` on the variant, written by
`assessVariantPlacement` / `assessDraftPlacements`; the full
assessment is deterministic and recomputed on demand, never stored
in a parallel record.

### Per-destination results (on what evidence)

| Destination                                                          | Assessed placement                                                                                                                       | Evidence                                                                                                                                                     |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Facebook, Threads, X, LinkedIn, Mastodon, Bluesky, Discord, Telegram | `direct-link`                                                                                                                            | adapter contract: `postTypes` includes `link`, `linkCards: 'native'`                                                                                         |
| Pinterest                                                            | `direct-link`                                                                                                                            | adapter contract (pin destination URL); board selection named as a publish-time constraint, not the placement                                                |
| Instagram                                                            | `bio-hub` when a published hub exists, else `manual-instructions`                                                                        | site resource (hub) / operator-assisted floor; contract proves captions are not clickable (`linkCards: 'none'`, media-only post types)                       |
| TikTok                                                               | `profile-link` only with account-declared `profileLink`, else `manual-instructions`                                                      | account-declared / operator-assisted; per-account eligibility never assumed                                                                                  |
| YouTube Short                                                        | `related-video`                                                                                                                          | operator-assisted (operator sets it in YouTube Studio); a Short carries no clickable link — the related video is an intermediary, not a direct website click |
| YouTube long-form                                                    | `direct-link` only with account-declared `descriptionLinks`; else `profile-link` with declared `profileLink`; else `manual-instructions` | account-declared; the contract alone never proves a YouTube caption link (no `link` post type)                                                               |
| Any network, account `unavailable`                                   | `unsupported`                                                                                                                            | no placement claimed for an unavailable account                                                                                                              |

Still honestly unsupported / never auto-assigned:

- **`story-link-assisted` is never an assessed placement.** It is
  named in Instagram's downgrade reasons as an operator-assisted
  option; the assessed floor is `manual-instructions`.
- YouTube with **unconfirmed format** takes the conservative path
  (`manual-instructions`) and says why — format is caller-supplied,
  never inferred.
- LinkedIn organization publishing is not claimed (needs the
  approved org permission, charter §7); the contract-proven claim
  is member publishing with a link.
- **Timing recommendations are NOT built.** Charter §7 allows them
  only from sufficient actual delivery data with an explicit sample
  size; no such data source exists yet (the production join is
  ACQ-01F's). Nothing here invents an optimal time.
- **No automatic repost on low impressions** — nothing in this
  slice reposts anything; that charter prohibition stands.

### The dispatch gate (charter §7: capability changes block safely)

`placementDispatchGate` runs in the executor
(`src/modules/social/tasks.ts`) after the approval-hash recheck,
before any provider resolution:

- **Unassessed variants pass untouched** — pre-ACQ and non-ACQ
  flows keep working exactly as before; their placement gap is the
  ACQ-01A spec validator's to name.
- An assessed variant **blocks** when its placement assessed to
  `unsupported`, when the account has become `unavailable`, or when
  **the account record changed after the evidence was taken**
  (`updatedAt > placementEvidenceAt`). Blocking settles the queue
  item + variant as a terminal validation failure whose
  `deadLetterReason` reads "Placement re-review required before
  dispatch: …" — **no publish attempt, no provider request, no
  handoff**. Validation kind ⇒ no automatic retry; the operator
  re-runs the assessment (re-review) and retries the item through
  the existing operator-retry gate.
- Reconciliation of an already-attempted item is never blocked —
  it is not a send.

### Exercise evidence (no new tables)

- API path: the publish attempt's own audit record (`request` json
  on `social-publish-attempts`) now carries `placement` +
  `placementEvidenceAt`.
- Handoff path: the handoff payload (built once in the executor,
  persisted on the queue row) gains `placement` +
  `placementInstructions` **only when the variant was assessed** —
  unassessed flows produce byte-identical payloads to before.
  Completion of a handoff remains `operator-reported` (CSI-01/03);
  no placement is ever claimed from a handoff itself.
- Evergreen recurrences copy `placement` + `placementEvidenceAt`
  to the next occurrence's variant; if the account changed in the
  meantime, the gate's freshness check catches it at dispatch.

### Workbench wiring

- **Preview** now enriches each candidate's `linkStrategy.assessed`
  with the real per-account assessment (account posture + hub
  state; a hub that cannot be loaded counts as no hub). Preview
  still writes nothing; the pure candidate builder still never
  assesses (a plan is not evidence — ACQ-01B's builder test stands).
- **Prepare** assesses every enqueued variant after candidate
  application and persists the claim pair; the §4 spec now reads
  the persisted assessment, so a contract-proven destination
  completes the spec, and an `unsupported` assessment still names
  `placement` as the gap (with the assessment's own timestamp).
  ACQ-01B's two assertions that placement was prepare's only
  missing family were updated in this delivery — that behavior
  change **is** this slice.
- **Route**: `POST { action: 'assess-draft', siteId, draftId }` on
  the workbench route — the re-review action the gate's failure
  message points operators at. Same operator-grant + site
  authorization as prepare.
- **Panel**: candidates show the assessed placement, its evidence
  kind, the operator instructions, and any downgrade reasons.

## Verification (local, this tree)

- **Unit**: D 25/25 (assessor matrix over the real adapter
  contracts, downgrade reasons, gate cases, service persistence
  over a fake store); A 12/12, B 15/15, C 17/17 re-run green.
  **Full unit suite: 562 files / 5,064 tests, all passed.**
- **Integration** (migrations-built DB): D 4/4 — prepare persists
  the claim and completes the spec; Instagram manual-instructions →
  bio-hub flip when a hub is published; the gate blocks after an
  account change with **zero publish attempts and zero external
  posts**, then re-review + operator retry dispatches and parks as
  a handoff carrying placement + instructions; an unassessed
  variant dispatches exactly as before with no placement keys
  invented. Regression batches green: B 4/4, C 8/8, A 3/3, CSI-03,
  SOI-13A (18 across the batch).
- **Ratchets**: privileged-call PASS with two hand-justified
  baseline changes in this commit (new `placement.ts` entry, 5
  calls; `tasks.ts` 38 → 40 for the gate's blocked settle);
  import-cycle PASS (no new cycles); boundary PASS; RC4 ledger
  PASS. The two pre-existing ratchet-down candidates are untouched
  and identical on the C base.
- **Typecheck**: clean (`NODE_OPTIONS=--max-old-space-size=4096`).
  **ESLint** on all touched files: clean. **Prettier**: all touched
  files formatted.
- **Migrations fresh/upgrade: NOT RUN on the stacked tree** — a
  VM replacement (~18:10 CT, mid-lane) wiped PostgreSQL and the
  platform's package restore was still in flight at commit time.
  D changes no schema, enum, or migration: the chain is
  byte-identical to ACQ-01C's delivered chain, which C's lane
  verified 209/209 fresh + upgrade PASS hours earlier. Both
  scripts were owed at recomposition — and are now PAID (below).
  Production build is CI's job, as always.

## Recomposition verification (fresh branch, this tree)

Full gauntlet re-run on `acq-01d-placement-strategy-v2` after the
recomposition (PostgreSQL 16 rebuilt after another VM
replacement; dedicated lane DBs `acq01d_release_acceptance` /
`acq01d_upgrade_acceptance`):

- **test:migrations:fresh — PASS**: 209/209 migrations applied,
  "Fresh migration acceptance passed."
- **test:migrations:upgrade — PASS**: "Upgrade rehearsal state
  passed: rc4-01 (20261126_120000_rc3_ce_monetization) ->
  current, zero data loss." The stacked lane's owed debt is paid.
- **Unit**: full suite 562 files / 5,064 tests, all passed —
  identical counts to the stacked-tree run.
- **Integration** (migrations-built DB): D 4/4 passed.
- **Ratchets**: privileged-call PASS, import-cycle PASS,
  boundary PASS, RC4 ledger PASS.
- **Typecheck**: clean (`NODE_OPTIONS=--max-old-space-size=4096`).
  **Prettier**: all 11 touched files clean.

## Seams and notes

- **Declared-evidence writer**: the assessor reads
  `profileLink` / `descriptionLinks` from the account's
  provider-declared capabilities json. That field is operator- and
  verification-writable today (CSI-03's verification surface owns
  account capability truth); no new writer was built — when
  verification confirms one of these features it records it there,
  and until then the honest answer is "not evidenced".
- **Account `updatedAt` is a coarse change signal**: any account
  edit (including a credential re-verification) after assessment
  forces re-review at dispatch. That is the charter's rule taken
  literally — blocking is safe and re-review is one action — and it
  is named here so the behavior is a decision, not a surprise.
- The approval hash does **not** cover placement (ACQ-01A design):
  placement is a strategy layer beside content approval, so
  re-assessment never invalidates an approval; the gate + evidence
  timestamps carry the safety instead.
- CSI-05B–H, ACQ-01E/F/G remain queued behind their owner
  questions, unchanged by this slice.
