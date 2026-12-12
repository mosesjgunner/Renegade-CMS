# SITE-02 PX-11 — Result: template capability preflight and install

**Base:** fresh GitHub main `75f67e1b` (merge of PR #296, SITE-03
CX-03 launch control center), fetched and verified by this lane
before the worktree was cut.
**Branch:** `v1-site-02-px11-template-install`
**Worktree:** `~/workspace/v1-site-02-px11-tree`
**Commit:** ONE parked local commit — see the lane report for the
SHA. No push, no PR.
**Progress log:** `~/workspace/rc3-wave3-logs/progress-site02-px11.md`
**Design:** `DESIGN.md` in this folder (read it for the declaration
shape, the evaluator's check order, and the honest non-goals).

## What was built (with proofs)

- **Capability declarations** (`starters/contracts.ts`,
  `starters/definitions.ts`): every starter now declares
  `requirements` — presentation semver range, required/optional
  modules, required collections, and provider requirements with
  plain-language next actions. `publication-community` declares the
  floor only; `campaign-commerce` declares Commerce required,
  Newsletter optional, the `products` + `donation-campaigns`
  collections, and a `payment-provider` provider requirement whose
  next action explains local test mode. No tier/plan field exists:
  the product models no per-site hosting tiers in the tree, so none
  is declared (recorded non-goal in DESIGN.md). Declaration-honesty
  fixtures prove the declared collections/modules match what the
  starter content actually writes.
- **Preflight evaluator** (`starters/preflight.ts`, new): a pure
  function over (starter declaration, install profile) returning
  `ready | ready-with-warnings | refused` with per-finding severity,
  code, plain-language message and next action, plus dependency
  provenance for every declared requirement. Checks: presentation
  range, theme registration, per-block component existence / version
  / `validate()` / selected-variant-declared / `requiresModules`
  (the R1 seam), required vs optional modules, required collections
  (naming the owning module), providers. A block whose component
  needs an off module is a **blocker** when the starter requires
  that module and an honest **warning** when it does not (the block
  renders its unavailable state; the install is not broken).
- **The install gate** (`starters/service.ts`): `installStarter`
  evaluates preflight after the starter/site are resolved and before
  the recipe run opens, anything is staged, or anything is written —
  a refused verdict throws listing every blocker with its next
  action, so a refusal leaves the site **byte-identical by
  construction**. This replaces the one dishonest seam in the old
  provisioner, which silently skipped products/donations when
  Commerce was off. The S2-10 idempotent return for a completed run
  is checked read-only (`getRecipeRun`) **before** the gate: a
  completed run is not an install attempt and is never refused. The
  run journal records `preflight` and `verify` steps with detail
  summaries. New service surface: `deriveInstallProfile` (registered
  collections from the running payload + an active
  merchant-connection probe), `preflightStarterInstall`, and
  `planStarterInstallWithPreflight` (collision plan + preflight —
  the plan an operator reviews before mutation).
- **Post-install verification** (`starters/verification.ts`, new):
  per-check report, never a bare boolean — status-installed, count
  checks for everything the definition installs (pages, articles,
  templates, patterns, globals, products, donation campaign),
  module-off recovery checks (a required collection no longer
  registered fails with the recovery next action: re-enable the
  module and restart; the records are untouched, no reinstall), and
  a render check that renders **every installed page-surface layout**
  through `PublicLayout` — the component the public route renders —
  failing on throws or `data-unavailable-component` markers.
  Template/pattern/global records are fragments and regions, not
  standalone pages (a template rendered bare throws on its
  page-context blocks — proven by the first integration run), so
  they are verified by the count checks and preflight's per-block
  validation. A failed verification fails the recipe run and the
  install throws with the failing checks named; a successful
  install returns the verification report to the caller.
- **Route surface** (`api/admin/starters/route.ts`, additive only):
  GET list items gain `requirements`; POST gains a `preflight`
  action; the `plan` action's result gains the `preflight` report.

## Proofs

- **Unit fixtures** (`tests/unit/site02-px11-template-install.test.ts`,
  19/19 PASS): floor profile derivation; `publication-community`
  ready on the floor with zero findings; `campaign-commerce`
  REFUSED on the floor (module-required + collection-missing
  blockers naming Commerce, `RENEGADE_MODULES` in the next action,
  products + donation-campaigns named); full profile yields exactly
  the provider warning, and `ready` once the provider is
  configured; newsletter-off yields module-off-block +
  module-optional warnings and no blockers; provenance entries;
  synthetic-starter refusals (presentation range, unknown component,
  component version, undeclared variant) and passes (declared
  variant, module-off form block warning, the appointment-CTA
  provider mechanism from PX-04); nested block walking;
  declaration honesty.
- **Integration** (`tests/integration/site02-px11-template-install.integration.test.ts`,
  5/5 PASS on the dedicated `px11_release_acceptance` DB, 195/195
  migrations): floor starter installs through the gate with
  `verification.verified === true` and journal `preflight` + `verify`
  steps done; commerce starter installs fully (products > 0,
  donation campaign = 1, plan verdict `ready-with-warnings` with
  exactly the provider finding); module-off refusal leaves the site
  byte-identical (site doc JSON equal, all counts 0, **no recipe run
  created**); the pre-existing non-empty refusal still aborts with
  the collision plan and the operator's record byte-identical;
  module-off recovery verification fails naming `RENEGADE_MODULES`
  and "no reinstall needed" with installed counts unchanged. The
  rc404 starter journey also re-ran green alongside (5/5), including
  its idempotency proof.
- **Existing SITE fixture suites** on this tree: 18 files / 307
  tests PASS (PX-01..09, starter-definitions, rc1-04c starter,
  onboarding, package contracts/workflow, host theme cycle, CAT-01
  freeze, pre-00 presentation, page builder).

## Gauntlet

- Full unit suite: **512 files / 4,406 tests PASS** (final tree).
  First full run (under heavy multi-lane contention) showed 15
  failures in 4 files; adjudicated one by one: `s2-10-recipe-execution`
  was a real regression from the gate's placement (the idempotent
  completed-run return was gated) — fixed by the read-only
  completed-run check before the gate, re-proven by s2-10, the full
  re-run, and the rc404 journey; the a11y contracts file and both
  comm files pass solo and on the final full run (the comm-06c
  digest test starves against its own 15 s timeout under parallel
  load — passes alone in ~7 s on this tree and on a base-lineage
  tree).
- Typecheck (`NODE_OPTIONS=--max-old-space-size=4096`): **zero
  errors**.
- Lint (`eslint . --max-warnings=0`): **clean**.
- Repo-wide `format:check` (pinned Prettier 3.6.2) on the final
  tree: **PASS**.
- Privileged-call baseline: 627 → **628 entries**, ratchet PASS,
  zero key drops. Delta is exactly: +1 key
  (`src/modules/starters/verification.ts` overrideAccess ×1, with a
  file-specific justification — the post-install layout read) and
  `src/modules/starters/service.ts` overrideAccess 31 → 32 (the
  merchant-connection probe in `deriveInstallProfile`). One
  pre-existing stale entry (an audience route `processEnv` read no
  longer present at base) was deliberately **kept** so this lane's
  delta stays exactly its own; the scanner reports it as a
  ratchet-down candidate for its owner.
- A VM replacement landed mid-lane (PostgreSQL rebuilt via
  `18b-pg-install.sh`, roles/DB restored, 195/195 migrations
  re-applied); the first post-replacement integration attempt
  against the unmigrated DB failed 42P01 and is not counted as a
  run.

## NOT RUN (honest labels)

- **Production build: NOT RUN locally** (rig OOM on this VM class);
  CI arbitrates on push.
- **Browser journeys: NOT RUN** — no browser harness covers the
  starter admin flow; the preflight/plan route surface is proven at
  the service layer and by fixtures, not in a browser.
- **D5 listing spot-checks (375/768/1440 + WCAG 2.2 AA): NOT RUN** —
  they belong to PX-13's catalog listing, not install time; install
  verification renders every installed page instead (stronger, and
  a different claim).

## Filed forward

- **PX-13 seam (the dependency):** the catalog lists from the same
  declarations this packet added — `requirements` on the GET list,
  `preflightStarterInstall` / `planStarterInstallWithPreflight` for
  per-install checks, and the D5 spot-check discipline at listing
  time. Nothing in PX-13 needs to re-derive requirements.
- **Pattern named-variant selection (from PX-03):** preflight
  validates the variant a block selects against the component's
  declared variants; pattern-level named variants ride the same
  block walk when PX-03's selection lands.
- **Appointment CTA (PX-04):** the provider-requirement mechanism
  is the preflight half of that note — a starter can declare a
  provider (e.g. a booking provider) and preflight warns with its
  next action until configured; fixture-proven with a synthetic
  `appointment-booking` provider.
- **Verification on demand:** `verifyStarterInstall` is callable
  independently of install (the recovery proof uses it so); a
  site-health/CX-03 rule consuming it is a follow-up, not this
  packet.
