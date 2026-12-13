# UX2-15 — Seeded-fixture plan

**Status: PREPARED / NOT RUN.** No fixture has been seeded for a human
session. This is the plan the staging candidate (protocol §4) must
implement before the first session; standing the fixtures up is part of
the owner-side staging prerequisite in RESULT §4.

Source: UX2-00 `test-plan.md` **TP-SEED** — "Seeded-site matrix for all
UX2 journey proofs: (1) minimal blog (lean modules), (2)
creator/community (catalog, rooms, members), (3) merchant (catalog,
checkout sandbox, bookings). Each seeded site gets an isolated DB per
standing rig practice." TP-SEED also rules: fixtures exist in part in
the tree's suites (demo-publication, CRE/V1 suites) — **consolidate, do
not fork**. The staging build reuses those seed paths wherever they
already produce the states below.

## The three seeded sites

### FIX-BLOG — minimal blog (lean modules)

- **Profile:** lean/minimal enabled-module set; one site, one owner.
- **Pre-seeded:** the site itself in post-setup state (owner enrolled),
  a small amount of ordinary published content so public pages are not
  empty (a welcome article and an about page **not** created by the
  participant — T-CRE-01's page must be the participant's own work, so
  the seeded content must not collide with its topic), bundled default
  theme, no optional providers configured.
- **Accounts issued per session:** one site-owner/creator test account.
- **Used by:** T-CRE-01 (V1-05 leg), T-CRE-02, T-OPS-01 (variant, §4).

### FIX-CREATOR — creator / community site

- **Profile:** full creator/community module set (catalog, rooms,
  members, audience/email with a non-live sink).
- **Pre-seeded:** one show with several published episodes (synthetic
  audio, rights-clean, generated for the study); a public article on
  the T-VIS-01 seeded topic; one open community room; a synthetic
  subscriber list with consent states recorded (all synthetic addresses
  at a sink domain); member, moderator and creator test accounts with
  distinct roles; one additional uploadable synthetic audio file
  reserved for T-CRE-03 (not already in the catalog).
- **Accounts issued per session:** creator, member, and moderator test
  accounts as the participant's assigned tasks require.
- **Used by:** T-CRE-03, T-CRE-04, T-VIS-01, T-MOD-01.

### FIX-MERCHANT — merchant site

- **Profile:** commerce modules on; **sandbox payment provider in test
  mode only** — no live keys, no real charges possible.
- **Pre-seeded:** one purchasable product with known price and stock;
  one bookable service with a constrained slot calendar (including a
  near-full day so the last-slot behaviour is reachable); shop policies
  pages present; merchant/operator account and a customer account (plus
  guest checkout configuration if the pinned build's seeded profile
  uses it — whichever is used is recorded on the scoring sheet).
- **Accounts issued per session:** merchant and customer test accounts.
- **Used by:** T-MER-01, T-MER-02, T-VIS-02.

## Per-session seeding rules

- **Synthetic data only.** Every name, address, email, payment token and
  media file in a fixture is fabricated for the study. Sandbox/test-mode
  payment credentials only; email goes to a non-live sink; nothing is
  published to a production site.
- **Known starting state.** Each site's reset state is a named,
  versioned fixture state. The scoring sheet records which fixture
  version and reset state each session started from (protocol §4
  pinning).
- **No participant leftovers.** Content, orders, bookings, posts or
  accounts created by a participant never carry into another
  participant's session (see reset, below) — both for measurement
  hygiene and because participant-created content is session evidence,
  not fixture material.

## Reset between participants

1. **Restore, don't clean by hand.** Between participants, each seeded
   site is returned to its named reset state by restoring the fixture
   snapshot / re-running the seed from scratch on an isolated database
   (one isolated DB per site per standing rig practice). Manual deletion
   of participant artifacts is not a reset — it cannot prove the
   starting state matched.
2. **Verify the reset.** Before the next session, a checklist pass
   confirms: seeded content present with correct visibility, participant
   artifacts absent, test accounts back to their issued credentials and
   roles, sandbox provider state clean (no dangling orders/bookings from
   the prior session), email sink emptied.
3. **Failed reset = no session.** If a site cannot be restored to the
   named state, the session is postponed and the failure recorded in the
   study log; sessions never start from an approximately-right fixture.
4. **Failed-operation variant (T-OPS-01).** The seeded failure is
   applied **after** the standard reset, from its scenario card, and is
   removed by the next standard reset. The failure is seeded through the
   product's own machinery or fixture tooling — never by corrupting the
   database directly in a way the product could not itself produce.
5. **End of study.** After the final session, staging fixtures are torn
   down with the staging candidate; the fixture definitions (seed code
   and this plan) are what persist, not participant data.
