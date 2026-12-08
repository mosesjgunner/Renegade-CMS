# V1-UX-01 — Information architecture and navigation — RESULT

## Verdict

The navigation audit found **no P0 and no P1**: every role gate holds in
the automated role × route matrix (57 cells), and public search leaks
nothing across roles or sites. Six new findings were filed (UXF-037 –
UXF-042: one P2, five P3); four are **FIXED** in this lane, two are
filed to UX-03. Of the UX-00 findings owned here, UXF-016 is fixed,
UXF-017 is partially fixed (its moderation half already lives with
UX-11), and the UXF-027 residual is closed. **No route moved** — every
existing URL behaves as before, so no redirects were needed and no
bookmark can break. **Moderated tree testing is NOT RUN** (no
participants); the automated matrix below is the executable
substitute, and the naming/grouping proposals that need human
validation are listed as proposals, not changes.

## Audit headline (findings by severity)

- **P0: 0. P1: 0.** No cross-role or cross-site disclosure through
  navigation or search (negative tests below).
- **P2: 1** — UXF-037: `/admin/operations` was orphaned (no inbound
  navigation link anywhere in `src/`). FIXED.
- **P3: 5** — UXF-038 duplicated Capability Center / Security links
  (FIXED); UXF-039 five paths defined in both shells, the Payload
  registrations unreachable (FIXED); UXF-040 member settings ↔ orders
  not cross-linked (FIXED); UXF-041 guided-setup in-page gate vs the
  operator pages' /login redirect (FILED → UX-03, consistency);
  UXF-042 signed-out orders gate renders an empty "No orders yet."
  list (FILED → UX-03).

## What changed, and the contract evidence for each choice

1. **Operations is reachable (UXF-037).** `PublishingLinks` gains an
   Operations link in the Platform group; the new frontend operator
   nav carries it too. The browser matrix proves staff reach it in
   both shells.
2. **One home for Capability Center / Security (UXF-038).**
   `PublishingLinks` no longer repeats the two links that
   `CapabilityCenterLink` already renders; that component is their
   single home. The differently-labeled "Themes (in Capability
   Center)" deep link stays — it is a documented GUI-06C
   discoverability link, not a duplicate entry; the browser assertion
   keys on labels (exactly one "Capability Center" entry, exactly one
   "Security", any further capabilities href must be the Themes deep
   link). This refinement of the lane's original href-count assertion
   is recorded in `raw/matrix-notes.md` (lead addendum), not made
   silently.
3. **The frontend operator shell has a real nav (UXF-016).** New
   `OperatorNav` (20 destinations: the 14 workspace pages plus
   Dashboard, Guided setup, Migration, Navigation, Security,
   Capability Center) renders in the `(frontend)/admin` layout with
   labels identical to the Payload nav for shared destinations and
   `aria-current="page"` on the current surface (the existing
   StudioNavigation pattern). Before this lane the shell's layout
   linked only Dashboard and Guided setup.
4. **Dead dual registrations removed (UXF-039).** The shell
   experiment (`raw/shell-experiment.json`) proves all five
   dual-registered paths — `/admin/audience`, `/admin/email-composer`,
   `/admin/releases`, `/admin/telemetry`, `/admin/workflow` — are
   served by the frontend shell on direct GET **and** when arrived at
   by clicking the Payload nav's own links. The five unreachable
   Payload view registrations in `src/payload.config.ts` are removed
   (the frontend pages render the same components, so no surface
   changes); the rc1-02c expectation was updated in the same delivery,
   with the reason recorded inline.
5. **A titled, honest admin not-found boundary (UXF-027 residual).**
   New `(frontend)/admin/not-found.tsx`: document title "Not
   available", neutral copy that claims neither cause (a missing page
   and a disabled module look the same), and Dashboard / Guided setup
   recovery links. This closes the last UXF-027 residual
   (`/admin/migration`'s capability-gated `notFound()` rendered with
   no title and no reason).
6. **Member settings ↔ orders cross-linked (UXF-040).** New
   `MemberSettingsNav` (Settings / Orders, `aria-current`) renders in
   the settings layout above both pages.
7. **Routine-path terminology (UXF-017, partial).** EmailComposer's
   slug link text is now "Email deliveries"; SocialCommandCenter:
   "Persisted Queue Items" → "Queue items", "Process Background
   Queue" → "Process queue now", "Native adapter" → "Built-in
   adapter", the page header shows the current draft's **title**
   instead of its raw ID, and the schedule success message states the
   created count ("N scheduled posts created" — one queue item is
   created per draft variant/account, verified against the drafts
   route). The moderation target-ID/JSON half stays with UXF-013
   (UX-11); the SocialCommandCenter save message still shows a raw ID
   — filed to the UX-05/UX-09 remainder.

## Automated navigation matrix (the tree-testing substitute)

`tests/browser/v1-ux01-navigation.spec.ts` (dev-server vehicle, the
UX-00/UX-02 pattern) + `tests/unit/v1-ux01-publishing-links.test.tsx`;
raw evidence in `raw/` (`navigation-matrix.csv`,
`shell-experiment.json`, `matrix-notes.md`).

- **Role × route matrix: 57 cells, all gate cells hold.** All 14
  frontend admin pages: signed-out and member → `/login`; staff →
  served. `/admin`: signed-out/member receive the Payload login/gate
  state, not the dashboard (scored on content markers — the SPA
  answers 200). `/members/settings` + orders: member served;
  signed-out and staff-without-member-session gated. `/studio` is
  member-gated (staff without a member session is gated too).
- **Negative tests PASS:** a draft never surfaces in public search
  (positive control: the published fixture does); another site's
  published article never surfaces on the host; `/search?site=<random
  UUID>` → 404. A role that cannot open a route cannot find it via
  search or nav either — the matrix's gate cells and the search
  negatives are that proof.
- **Module gates match the routes:** the unit test derives the
  registered collection sets from the real gating machinery
  (`registeredPayloadDomains` + `gatePayloadRegistrations` +
  `parseEnabledModules`) for the lean floor and `RENEGADE_MODULES=all`,
  and proves every PublishingLinks href resolves to a known route and
  each of the 11 module-gated links is present **iff** its collection
  is registered. The two profiles differ, so the iff checks are
  load-bearing. 5/5 pass.
- All browser runs were **post-fix** (the fixes landed before the
  first browser run; no pre-fix browser run exists — the pre-fix state
  is the UX-00 baseline plus the git diff).

## Legacy-URL compatibility

No route moved, was renamed, or was removed in this lane. The five
de-duplicated paths serve the same components through the same URLs;
the Payload view removals change no URL's behavior (proven by the
shell experiment's before-state and the matrix's after-state).
Redirects added: **none — none were needed.**

## Proposals — recorded, NOT implemented (need human validation)

- **Space / site / publication glossary (UXF-018):** the owner's
  vocabulary call; needs his ruling, then a copy sweep.
- **Renaming the Payload nav groups to the spec §3.1 names:** the
  existing groups (Everyday / Growth / Operations / Platform) are
  already task-oriented (GUI-03B); renaming to the spec's labels is a
  card-sort question, not an evidence-backed fix.
- **Command palette / search shortcuts:** no demand evidence in hand;
  not built (spec §5.4 gates them on evidence).
- **Admin breadcrumbs rollout:** public breadcrumbs already exist
  with `aria-current`; admin surfaces use the nav's active state.
  A breadcrumb convention for deep admin pages needs tree-test
  evidence before standardizing.
- **One-chrome shell unification:** the Payload chrome is vendor;
  unifying means embedding or replacing it — a product decision, not
  a lane fix. What this lane fixed is the asymmetry *within* the
  product's own shell.
- **Payload collection-group taxonomy** ("Media" vs "Media
  publishing" overlap across ~66 collections / ~20 groups): labels
  are mostly human already; a regrouping needs the same card-sort
  validation.

## NOT RUN

- **Moderated tree testing / card sorting / any human-participant
  method — NOT RUN** (no participants exist). Nothing in this lane
  claims human validation.
- **Production build / smoke / browser gate — NOT RUN locally** (the
  local production build OOMs on this VM by design); CI arbitrates on
  the PR.
- Axe: the touched surfaces are covered by the matrix spec's
  assertions (nav landmarks, `aria-current`); a dedicated axe sweep
  of the operator shell belongs to UX-14's shell pass (UXF-034/035
  already filed there). No new axe violations were introduced by the
  new components (both navs are single landmarks with labeled
  `aria-label`s and list-free link groups matching the existing
  StudioNavigation pattern).

## Gauntlet (CI order, this tree)

- Fresh migrations PASS · seed PASS · upgrade migrations PASS
  (rc4-01 → current, zero data loss) — run twice: once before, once
  after a mid-lane VM replacement wiped PostgreSQL (PG16 reinstalled
  by the platform's intent replay; role/DBs recreated from the env
  files).
- format:check PASS (repo-wide; the four new files needed one
  prettier pass) · lint PASS · typecheck PASS.
- Unit: **3,534 passed / 0 failed** (415 files; baseline 3,529 + the
  5 new navigation tests).
- Integration: **961 passed / 0 failed tests** (997 total, 36
  skipped) in the full local run, with 2 suite-level failures
  (`rc322-federation-demo`, `rc415-identity-chain`) — both fail at
  setup on a cross-suite "localhost" canonical-origin collision
  between sites created by parallel suites. **The identical failures
  reproduce on the unmodified UX-02 baseline (5d1066c)** — its full
  run: 960 passed / 1 failed, the same two suites plus an
  upgrade-migration assertion — so they pre-date this lane and are a
  local-rig full-suite phenomenon; CI is the arbiter. All three
  affected files pass standalone on this tree (**18/18**). (The first
  local attempt was killed mid-suite by a VM replacement; its residue
  is what the baseline comparison and the standalone re-runs
  control for.)
- UX ledger checker: **PASS** (90 areas; verdicts/lanes/surface
  counts agree, CSV + MD).
- Browser: navigation spec **5 passed / 0 failed** on the final tree
  (shell experiment, role × route matrix, search negatives, post-fix
  assertions incl. the refined label-keyed UXF-038 contract);
  first-run regression spec **1 passed** (the full UX-02 journey
  re-run as this lane's regression).

## Files

Production: `src/payload.config.ts` (5 dead view registrations
removed), `src/modules/admin/PublishingLinks.tsx` (Operations link;
duplicates removed), `src/modules/admin/OperatorNav.tsx` (new),
`src/app/(frontend)/admin/layout.tsx`,
`src/app/(frontend)/admin/not-found.tsx` (new),
`src/modules/public/MemberSettingsNav.tsx` (new),
`src/app/(frontend)/members/settings/layout.tsx`,
`src/modules/admin/EmailComposer.tsx`,
`src/modules/admin/SocialCommandCenter.tsx`.
Tests: `tests/browser/v1-ux01-navigation.spec.ts` (new),
`tests/unit/v1-ux01-publishing-links.test.tsx` (new),
`tests/unit/dist-03-social-command-center.test.tsx` (one label
expectation), `tests/rc1-02c/verify-02c.ts` (view expectation, same
delivery). Docs: `docs/v1/ux/UX-BACKLOG.md` dispositions,
`docs/v1/ux/evidence/UX-01/` (this RESULT + raw matrix evidence).
Disclosure: three frozen RC1-era harness scripts
(`tests/rc1-08b/verify.ts`, `tests/rc1-08c/verify.ts`,
`tests/rc1-r08-social/verify-local.ts`) read the social header's
testid text as a draft ID; they are not part of any CI suite and were
left untouched — the header now shows the draft title there.
