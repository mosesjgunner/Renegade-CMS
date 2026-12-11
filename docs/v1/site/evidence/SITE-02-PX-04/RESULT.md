# SITE-02 PX-04 — Result: widget kit A (core and business components)

Packet: V1-SITE-02 §8 PX-04. Status: **BUILT, parked as ONE local
commit — no push, no PR** (pushes wait for the owner's tap).
Design: `DESIGN.md` in this folder.

## 1. Lane history

The first PX-04 lane was **stopped by the runtime execution-risk
guard** during the gauntlet phase (while reading the privileged-call
baseline entry for `public-queries.ts`), with all implementation
complete and state preserved. Per the owner's standing rule the
lane was re-fired **once** from the preserved state; this result
combines both runs, labelled as such. No second stop occurred.

## 2. Base, branch, composition

- **Base**: fresh GitHub main `01e71c1` (merge of #278; fetched and
  verified by the first lane before the worktree was cut).
- **Branch / worktree**: `v1-site-02-px04-widget-kit-a` in
  `~/workspace/v1-site-02-px04-tree`.
- **Composition**: PX-03's commit `86a3876` (which composes PX-02
  `44076d2`, which composes PX-01 R1 `58e6816`) cherry-picked
  `--no-commit` onto the base; all 32 files cmp-verified
  **byte-identical** to the PX-03 tree. Baseline fixtures on the
  composed tree before PX-04 work: PX-01 18/18 + PX-02 23/23 +
  PX-03 23/23 PASS (first lane).
- The re-fire verified the preserved tree before touching anything:
  HEAD `01e71c1`, the 32 composition files staged, the PX-04 layer
  uncommitted on top (contracts.ts, public-queries.ts,
  puck-adapter.ts, themes/components.tsx, themes/starter.css) plus
  the three new files (icons.tsx, NewsletterCapture.tsx, the PX-04
  test suite). State matched the progress log exactly.
- The single commit = composition + PX-04 layer (whichever packet
  pushes first carries the earlier work; identical hunks compose
  out).

## 3. What was built

Per `DESIGN.md`: eight components made real (faq accordion,
comparison-table, chart-and-stat, video, audio, team, pull-quote,
feature-grid), thirteen new components (testimonials,
pricing-table, business-hours, service-list, contact-info,
button-group, divider, spacer, callout, badge, icon,
certifications, steps), the curated 12-icon inline-SVG module, the
`NewsletterCapture` inline form, `HydratedVideo`/`HydratedAudio`
contracts + resolvers, the three PX-00 findings resolved
(donation defaults neutralized + dedup decision recorded,
contact-form-placeholder retired from the palette with
byte-identical legacy fallback, newsletter-cta inline mode), and
variantStyles declared on eight components.

## 4. Gauntlet

- **PX-04 unit fixtures**: 29/29 PASS (first lane; re-run green
  after formatting and after the typecheck fix below — PX-04 +
  RC4-03 together 234/234 on the final tree).
- **RC4-03 a11y component contracts**: 205/205 PASS (first lane;
  the suite grew with the new components; inner card titles render
  as styled text to satisfy the exactly-one-heading contract).
  Re-run on the final tree inside the a11y batch: 220/220 PASS.
- **Adjacent unit suites** (first lane): PX-01, PX-02, PX-03,
  RC1-04D, RC1-04E, S2-06, PRE-06, PRE-03 — 121/121 PASS. Re-run
  after formatting on the final tree: 150/150 PASS (the same set
  plus the PX-04 suite).
- **Full unit suite** (re-fire): **492 test files, 4,092 tests,
  all PASS** (`vitest run tests/unit`). Honest scope note: this run
  predates the formatting pass and the `lastTextIndex` fix below;
  every suite touching the changed files was re-run green on the
  final tree (PX-04 29/29, RC4-03 205/205, adjacent 150/150,
  RC4-14 ratchet tests 8/8).
- **Privileged-call ratchet**: the scanner initially FAILed —
  `public-queries.ts` overrideAccess 6 → 8 from the two new
  resolvers. Baseline updated in-lane per the ratchet's own rule
  (count 8, justification extended; see DESIGN §7). Scanner re-run:
  **PASS** (overrideAccess 365 files / 2,588 occurrences).
  Set-compare vs base `01e71c1`: **616 keys both sides, zero
  dropped, zero added**; the only count changes on shared keys are
  public-queries.ts 6→8 (PX-04) and composition.ts 25→31 (PX-03's
  own in-lane update, inside the composition).
- **Format**: the first repo-wide `format:check` (pinned Prettier
  3.6.2) flagged exactly the four PX-04-layer files
  (NewsletterCapture.tsx, public-queries.ts, themes/components.tsx,
  the PX-04 test suite); all four formatted; repo-wide re-check
  **PASS** ("All matched files use Prettier code style!").
- **Typecheck**: the first full run found four errors in
  `themes/components.tsx` — `Array.prototype.findLastIndex` is
  outside this repo's TS lib target (plus two implicit-any
  parameters it dragged in). Fixed with a `lastTextIndex` helper
  of identical semantics next to the existing prop helpers; the
  comparison-table column-trimming behavior is unchanged and its
  fixtures re-run green. Re-run with
  `NODE_OPTIONS=--max-old-space-size=4096`: **exit 0, zero errors**
  (main was type-clean at `01e71c1` and stays that way). Tooling
  note: the typecheck script rewrote `next-env.d.ts` to point at
  its scratch types directory — a side effect, restored; it is not
  part of this delivery.
- **Lint**: ESLint `--max-warnings=0` on all 26 touched code files
  — clean, zero errors, zero warnings. (`next-env.d.ts` is
  eslint-ignored by design and was restored anyway.)
- **Integration** (re-fire; PostgreSQL rebuilt via
  `18b-pg-install.sh` after the VM replacement, dedicated
  `px04_release_acceptance` DB created fresh, **195/195
  migrations** applied): page-builder-acceptance +
  pre-06-presentation-pass-gate + rc404-presentation-journeys +
  site02-px03-layout-patterns — **17/17 PASS**;
  aud-public-subscription-journey (the newsletter-capture seam) —
  **4/4 PASS**.

## 5. NOT RUN (honest labels)

- **Production build: NOT RUN locally** (rig OOM on this VM; CI is
  the build arbiter, per the standing pattern).
- **Browser journeys / live viewport proof: NOT RUN** — no browser
  harness in this lane. The 320px no-overflow claim rests on the
  CSS construction (minmax(0,…) tracks, `min-width: 0` children,
  collapse breakpoints) pinned by fixtures, not on a measured
  viewport. The `NewsletterCapture` journey is proven at the API
  contract + integration level, not by a mounted browser form.
- **Full `verify:release` chain: NOT RUN locally** — the stages
  this packet touches were run individually above; the canonical
  chain runs in CI on push.

## 6. Filed forward to PX-05+

- Background-media / fullscreen hero (PX-05 decision point —
  needs R1 vocabulary for media backgrounds / viewport height).
- Timeline; location list and restaurant menu (PX-13); review
  list (no provider adapter); appointment CTA (PX-11 preflight);
  standalone accordion/tabs runtime (PX-06); announcement bar
  (PX-07).
- Pattern named-variant selection on instances (PX-11 territory —
  patterns have no variant field).
- BuilderShell policy threading (carried from PX-02).
