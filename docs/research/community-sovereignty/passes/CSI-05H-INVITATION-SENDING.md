# CSI-05H — Invitation Sending

**Program:** CSI — Community Sovereignty & Universal Distribution; CSI-05 Migration & Portability Engine
**Deliverable:** CSI-05 charter §3 step 8 + §5 invitation rules, gates M10/M12 (invitation half);
the invitation-sending slice named throughout the charter without its own letter, assigned
05H by Harbor's Dec 25, 2026 conveyor ruling (reversible on Matthew's word).
**Scope of this document:** What was built, the rules it enforces, and the verification
record. Platform adapters (05B–05F) and cutover (05G) are separate slices.

## Baseline record

| Field           | Value                                                                                                                                                                                                                                                          |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repository      | https://github.com/mosesjgunner/Renegade-CMS                                                                                                                                                                                                                   |
| Base commit     | `305e2018` — "Merge pull request #394" (refs/gh/main, re-fetched and confirmed at build time); recomposed onto `d2817a84` before park (see the recomposition addendum)                                                                                         |
| Branch          | `csi-05h-invitations-v2` (local only; pushes/merges are the owner's). The v1 branch `csi-05h-invitations` at `dcdae5c4` is preserved, superseded by v2.                                                                                                        |
| Migration chain | `20261225_140000_csi05h_invitations` — created chained after `20261225_120000_soi12_release` (main's tail at creation); on the recomposed delivery it sits directly after CSI-05B's `20261225_130000_csi05b_adapter_registry`, which landed first via PR #399. |
| Founding docs   | CSI-05 charter (adopted Dec 14, 2026); CSI-05A pass file (the foundation this builds on)                                                                                                                                                                       |

## What the pass builds — the settled trio

### 1. A new migration-invitation purpose

`migration-invitation` joins the frozen email purpose-to-class policy
(`src/modules/email/classes.ts`) as an **operational** purpose. A migration
invitation is a service transition notice to a person whose consent the
migration imported with evidence — it is not marketing, so it never rides
the audience boundary or the audience outbox. It dispatches through the
existing durable `email-intents` outbox (pause-checked, lease-owned,
reconcile-or-quarantine on unknown outcomes). The `EmailIntents.purpose`
select gains the value, and the migration adds it to
`enum_email_intents_purpose`.

### 2. A durable per-recipient record

New collection `migration-invitations` (additive migration; claimed in
the module registry composition as a floor resident alongside the
`email-intents` family it sends through — Lean 87 / all-modules 284
collections, golden fixture and pinned counts updated in this delivery).
One row per (site, migration project, recipient address), written only
by the invitation service. The row carries the contact it came from, the
consent basis and evidence snapshot, the approval record, the linked
email intent, lifecycle events, and — for blocked recipients — the exact
block reason. Only the SHA-256 hash of the single-use claim token is
stored; the token itself appears once, inside the encrypted intent
payload. Rows are never an account, a subscription, or an affiliate
artifact: invitations and affiliate mechanics stay separate systems with
separate vocabulary.

### 3. Canonical suppression/opt-out, re-checked at send time

Eligibility is one pure rule (`classifyInvitationCandidate`) shared by
prepare-time classification and the send-time re-check, so the two can
never drift:

- **Subscribed-with-evidence ONLY.** Imported consent state
  `subscribed` with recorded evidence is the only eligible state.
  Unknown consent is excluded by default; imported unsubscribes are
  excluded; a subscribed claim without evidence is excluded.
- Any row on the canonical `suppressions` ledger (site-scoped or
  global, any reason) blocks. A subscriber record that is unsubscribed,
  globally unsubscribed, or suppressed blocks. Blocked/archived
  contacts block.
- At send time every approved row is re-gated against the CURRENT
  contact consent, suppression ledger and subscriber state immediately
  before its intent is enqueued. A suppression or opt-out that lands
  after approval still blocks the send; the row is marked `suppressed`
  with the reason and counted.
- Opt-outs are recorded through the canonical ledger
  (`recordMigrationInvitationOptOut` writes a `suppressions` row,
  reason `unsubscribe`, source `migration-invitation`) and eagerly mark
  pending invitations for that address as suppressed.
- **No silent drops.** Prepare records EVERY imported candidate —
  eligible rows as `candidate`, ineligible rows as `blocked` with the
  reason — and every tally (prepare, approve, send, summary) accounts
  for every recorded recipient against real counts.

### The operator flow (three separate approvals, charter §3 step 5)

`prepare` (build/refresh the records; sends nothing) → `approve` (the
invitation send approval, distinct from plan approval and publish
approval; only `candidate` rows can be approved) → `send` (re-check,
enqueue, dispatch through the outbox). `revoke` stops a pending
invitation immediately. The Migration Center gains an invitations route
(`api/migration/center/projects/[projectId]/invitations`) exposing the
counts-only summary on GET and one explicit action per POST, gated by
the same `canUseMigrationCenter` grant as the rest of the Center.

Send outcomes map onto the record honestly: provider-accepted →
`sent`; pause-held / retry-scheduled / unknown-outcome → stays
`queued` (the outbox owns recovery; an unknown outcome is reconciled
or quarantined by the outbox, never resent blindly); expired →
`expired`; rejected → `failed`.

## Hard owner rules honored

- **Nothing real was sent.** No live provider call was made or
  presented as proof. Sends happen only when an operator invokes the
  send action as a separate later decision; the build's own tests use
  a harness adapter.
- **Live email deliverability has never been proven in this repo.**
  That remains an honest gap after this pass: the machinery is proven
  against a harness adapter on a migrations-built database, not
  against a real provider, a real inbox, or real DNS/SPF/DKIM.
- Default audience subscribed-with-evidence only; dropped/suppressed
  counts are always shown against real tallies.
- Anti-spam doctrine: block trouble by default. Invitations are not
  affiliate mechanics — no referral codes, no commissions, no rewards.
- The software stays unlimited: no plan limits are enforced anywhere
  in this pass.

## Verification

All numbers below are from runs on this tree (base `305e2018` + this
pass), against migrations-built PostgreSQL databases, in CI order:

- **Fresh migrations PASS** — 229-migration chain applied from empty,
  `20261225_140000_csi05h_invitations` last.
- **Seed PASS** — fixture seed on the migrations-built database.
- **Upgrade migrations PASS** — `test:migrations:upgrade` rehearsal,
  zero data loss. No baseline-era (`20260914_110000`) collection gains
  a column in this pass (the new collection is post-baseline and the
  only existing-schema change is an additive enum value), so no
  verify-upgrade-migration sentinel conversion was required; the gate
  was run anyway and passed.
- **Migration down/up round-trip PASS** — the new migration's `down`
  then `up` re-applied cleanly on the migrations-built database.
- **Format PASS** — repo-wide `prettier --check`, no scoped list.
- **Lint PASS** — `eslint . --max-warnings=0`, exit 0.
- **Typecheck PASS** — exit 0 (4096 MB heap on this VM).
- **Ratchets PASS** — regression gate green: record consistency,
  privileged calls, import cycles, architecture boundaries, RC4
  ledger. Hand-justified entries added during the build (no baseline
  regenerated wholesale): privileged calls — `invitations.ts`
  overrideAccess ×23 (service runs behind the route-layer grant) and
  the invitations route `processEnv` ×1 (APP_URL claim-link origin);
  boundaries — the 2 edges every Migration Center route carries
  (route → migration barrel, route → migration/access), the CSI-05A
  shape. Presentation-bundles SKIP — no local `.next`; CI's gate.
- **Unit PASS** — full suite 5,380/5,380 (595 files), including the
  new CSI-05H unit file (9 tests: purpose-to-class mapping and the
  eligibility matrix).
- **Integration** — CSI-05H 4/4 on the migrations-built acceptance DB
  (prepare tallies with blocked reasons counted; prepare sends
  nothing; separate approval; opt-out after approval blocks the send;
  suppression landing between approval and send is caught by the
  send-time re-check; hash-only token storage proven against the
  harness adapter's captured request; revoke stops a send). Neighbors
  CSI-05A 4/4 and RC3 email-intents isolation 6/6 in the same run.
  Full integration: 1,296 passed / 2 failed / 48 skipped (246 files),
  the 4 failing files being exactly the set SOI-12 already attributed
  with evidence, none touching this pass: `upgrade-migration` (the
  test's 60-second child-process timeout on this VM — the upgrade
  script itself passes standalone in 56s, above), `video-project-store`
  (distro ffprobe 9.1 frame-rate string `144/5` vs `30/1`; CI uses the
  repo's pinned ffmpeg, absent here), and `rc322-federation-demo` +
  `rc415-identity-chain` (pre-existing cross-suite seeded-site
  collision on a shared DB — both PASS solo, 17/17, on a fresh-seeded
  database on this tree).
- **Production build + boot smoke NOT RUN locally** — CI is the
  arbiter, as with every prior delivery in this program.

Incidents during the build, for the record: EDQUOT hit twice (the
known invisible home quota) and was cleared with the documented
pressure valves (caches + the parked R1 lane's `node_modules`, never
`--force`, no active lane touched); the VM was replaced twice —
once killing the first full-integration run (SIGTERM, invalid run,
re-run in full afterward) and once wiping `/tmp` and the PostgreSQL
install, which was rebuilt from the repo's install script with role
and databases recreated before any suite was trusted. Every number
above is from a run after the final tree state was reached.

## Honest gaps

- Live email deliverability is unproven (see above) — no live sends,
  no provider proof, no inbox placement evidence.
- The claim journey itself (landing page that consumes the token and
  verifies identity, charter §5) is CSI-06 onboarding territory; this
  pass ships the token contract (single-use fields, hash-only storage,
  7-day expiry, revocable) and the send machinery, not the claim page.
- No jobs task slug is added: sending is a bounded synchronous batch
  per operator action over the approved set, with durability on the
  invitation rows and the email-intents outbox. A queued sweep for
  very large approved sets is future work, named here rather than
  silently absent.

## Recomposition addendum — v2 on main `d2817a84` (Dec 25, 2026)

CSI-05B merged (PR #399) plus the dots' PRs #395–#398 while this pass
was in verification, moving main `305e2018` → `d2817a84`. The v1
delivery (`dcdae5c4`, tree `864f5d51`) was recomposed onto fresh main
as v2: cherry-pick conflicted on exactly the two predicted registry
files. `src/migrations/index.ts` was resolved as the explicit UNION
(main's `20261225_130000_csi05b_adapter_registry` entry and import
kept verbatim; the CSI-05H `20261225_140000_csi05h_invitations`
entry and import appended after it — ascending order soi12 120000 →
05B 130000 → 05H 140000); the migration barrel
`src/modules/portability/migration/index.ts` auto-merged to the true
union (05B's `adapters`/`facebook-groups` exports plus this pass's
`invitations` export). Union proof: composed-vs-main diff = exactly
this pass's 17 files; every non-index file byte-identical to the v1
delivery; the index diff vs main shows ONLY the CSI-05H import +
entry added. All verification numbers in the section above were
re-run on the composed tree where they are marked v2; the v1 numbers
stand as the original delivery's record.

**V2 re-verification on the composed tree (all PASS):** fresh
migrations — 230-migration chain from empty, tail applied in order
soi12_release → csi05b_adapter_registry → csi05h_invitations; seed
PASS; upgrade migrations PASS, zero data loss; repo-wide format
PASS; lint PASS; typecheck PASS; ratchets PASS (presentation-bundles
SKIP, no local `.next`); full unit 5,414/5,414 (600 files);
targeted integration 18/18 (CSI-05H 4/4, CSI-05A 4/4, CSI-05B 4/4,
RC3 email-intents isolation 6/6) on the migrations-built
`csi05h2_release_acceptance`. The full integration suite was run on
the v1 tree (numbers above); on the composed tree the targeted set
above plus the full unit suite stand as the recomposition proof, per
the SOI-10 v3 precedent.

## Delivery addendum — recomposition onto main `23200b6e` (Dec 26, 2026)

Matthew's go (Dec 26, 04:33 CT) fired this parked delivery. Main had
moved `d2817a84` → `23200b6e` (PR #404 CSI-05E bbPress + dots' #403 +
R1 #393). The v2 delivery was recomposed onto fresh main: cherry-pick
conflicted on nothing — the one shared file,
`src/modules/portability/migration/index.ts`, auto-merged to the true
union (main's `bbpress` export kept verbatim, this pass's `invitations`
export added). Union proof: composed-vs-main diff = exactly this pass's
17 files; every non-index file byte-identical to the parked v2 delivery;
the `src/migrations/index.ts` diff vs main shows ONLY the CSI-05H import

- entry appended after `20261225_130000_csi05b_adapter_registry` (fresh
  main's tail — no sibling added a migration; chain is 230). Golden counts
  recomputed honestly against fresh main: main alone is Lean 86 /
  all-modules 283, so this pass's +1 collection gives **Lean 87 /
  all-modules 284** — the park numbers, re-derived, not copied.

**Recomposed-tree verification (all PASS, CI order, commit
`4ae71662`, tree `dfcd9dc4` before this addendum):** fresh migrations —
230-migration chain from empty, tail applied in order
csi05b_adapter_registry → csi05h_invitations; seed PASS; upgrade
migrations PASS, zero data loss; repo-wide format PASS; lint PASS;
typecheck PASS (4096 MB heap on this VM — the default heap OOMs, an
environment limit, not a code failure); ratchets PASS incl.
privileged-call baseline scan (presentation-bundles SKIP — no local
`.next`; CI's gate, same as park); targeted unit 24/24 (CSI-05H 9 +
module-registry golden gate + payload-domains); targeted integration
18/18 (CSI-05H 4/4, CSI-05A 4/4, CSI-05B 4/4, RC3 email-intents
isolation 6/6) on the migrations-built `csi05h3_release_acceptance`
database. Zero live sends — harness adapter only; live email
deliverability remains unproven, as stated above.
