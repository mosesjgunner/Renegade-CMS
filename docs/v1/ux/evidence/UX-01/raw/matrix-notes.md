# UX-01 navigation matrix — raw notes (Worker B, measurement)

Automated role/module navigation matrix for V1-UX-01 (information
architecture & navigation). This is the executable substitute for
moderated tree testing. **Moderated tree testing / human usability
testing is NOT RUN — no human participants; nothing here claims
otherwise.**

## Vehicle & commands

- Vehicle: local dev server (`next dev`, Turbopack) booted by
  Playwright via `E2E_WEB_SERVER_COMMAND='npm run dev'` on port 3110
  against the gate-prepared browser database
  (`renegade_browser_release_acceptance`), the UX-00/UX-02 pattern.
  Dev-mode artifacts apply (Next dev overlay present in page
  snapshots; latencies are dev compiles on a 1.5-CPU rig, not product
  timings).
- DB prep (the browser DB was empty on arrival, and again after a VM
  replacement mid-run wiped PostgreSQL — reinstalled PG16, recreated
  role/DBs, re-ran both steps):
  - `python3 ~/workspace/with-env.py ~/workspace/rc3-wave3-logs/ux00-browser-env.local npm run db:migrate`
  - `ALLOW_FIXTURE_SEED=true RENEGADE_MODULES=all RENEGADE_ALLOW_UNSAFE_COLLECTION_COUNT=true python3 ~/workspace/with-env.py ~/workspace/rc3-wave3-logs/ux00-browser-env.local npm run db:seed`
- Browser spec:
  `E2E_WEB_SERVER_COMMAND='npm run dev' python3 ~/workspace/with-env.py ~/workspace/rc3-wave3-logs/ux00-browser-env.local npm run test:browser -- tests/browser/v1-ux01-navigation.spec.ts`
- Unit test:
  `python3 ~/workspace/with-env.py ~/workspace/rc3-wave3-logs/ux00-env.local npx vitest run tests/unit/v1-ux01-publishing-links.test.tsx`

## Fixture identities

- Staff: seeded operator `river@example.test` (role `staff`), session
  minted by the real `createPasskeySession` (rc3-03 pattern), cookie
  `renegade-passkey`.
- Member: `ux01-member-<runTag>@example.test`, signed in via a real
  magic link (`issueMagicLink` → `/member-auth/verify`), cookie
  `renegade-member` (comm-01 pattern).
- Host site (what `localhost:3110` resolves to in
  `LOCAL_E2E_TEST_MODE`): `analytics-e2e` site + its `analytics-e2e`
  publication (global-setup fixtures).
- Search fixtures (per run, `<runTag>` = random 8-hex suffix):
  published article `UX01 Probe Published ux01pub<runTag>`, draft
  `UX01 Probe Draft ux01draft<runTag>` on the host site; a second site
  `ux01-other-<runTag>` with published article
  `UX01 Other Site Article ux01other<runTag>`.
  (Fixture quirk: the publications create can throw a versions-upsert
  error after the row commits; the spec falls back to finding the
  committed row.)

## Shell-experiment verdict (raw: shell-experiment.json)

All five dual-registered paths are served by the **frontend shell**
on a direct staff GET — Site pill (`Site:` ActiveSiteIndicator) +
Operator nav present, no Payload markers — for /admin/audience,
/admin/email-composer, /admin/releases, /admin/telemetry,
/admin/workflow. The Payload custom views registered for the same
paths in `src/payload.config.ts` are shadowed by the
`(frontend)/admin/*` pages.

Second arrival: from the Payload dashboard, clicking PublishingLinks'
"Audience" link navigates (urlTrail `/admin` → `/admin/audience`)
and lands on the **frontend shell** too. So even navigation that
starts inside the Payload shell exits it for these five paths.

## Matrix tally (raw: navigation-matrix.csv)

57 cells recorded (3 roles × 19 routes). Gate cells all hold:

- All 14 frontend admin pages: signed-out and member → redirect to
  `/login`; staff → 200 served. **No cross-role disclosure; no P0.**
- `/admin` (Payload): signed-out/member get HTTP 200 at the same URL
  but the Payload **login/gate state**, not the dashboard (the SPA
  answers 200 — status alone would have misread this; the cell is
  scored on dashboard markers).
- `/guided-setup`: the task brief expected a `/login` redirect; the
  actual gate is **in-page**: signed-out/member stay on `/guided-setup`
  (200) with a sign-in gate and no workspace data (the data API
  401/403s correctly); staff gets the workspace. Not a disclosure,
  but the gate shape differs from the brief.
- `/members/settings`: member served (profile form); signed-out and
  staff-without-member-session get the sign-in gate. `/members/settings/orders`:
  member served; signed-out/staff get "Sign in to see your orders."
  (the page also renders an empty "No orders yet." list under the
  gate message — cosmetic, recorded in the CSV note).
- `/studio`: member served; signed-out AND staff (no member session)
  get the studio sign-in gate — the studio is member-gated, not
  staff-gated.

## Search negatives

Pass. Published fixture surfaces by title (positive control); the
draft returns "No public results found" and never its title; the
other site's published article likewise never surfaces on the host;
`/search?site=<random non-host UUID>` → 404. (Assertion note: the
search page echoes the query string in its no-results line, so
assertions key on result titles, not the bare token — first version
of this test false-failed on the echo.)

## Post-fix assertions (d) — run POST-fix

Worker A's fixes were already in the tree before the first browser
run (PublishingLinks, admin layout + OperatorNav, admin not-found,
settings layout + MemberSettingsNav, EmailComposer,
SocialCommandCenter); every browser run reported here is **post-fix**
(no pre-fix browser run exists; the pre-fix state is visible in git
diff). Results:

- (i) Payload nav `/admin/capabilities` count = **2 — FAIL** (expected
  exactly 1). Breakdown: PublishingLinks' "Themes (in Capability
  Center)" link + the separate `CapabilityCenterLink` beforeNavLinks
  component's "Capability Center" link. Worker A removed the
  duplicate that was inside PublishingLinks' Platform group, but the
  nav as rendered still carries two capabilities links.
  `/admin/security` count = 1 — PASS.
- (ii) Payload nav contains `/admin/operations` — PASS.
- (iii) Frontend `/admin/operations` shows `nav[aria-label="Operator"]`
  with sibling links and `aria-current="page"` on Operations — PASS.
- (iv) `/members/settings` and `/members/settings/orders` show the
  Member settings nav with `aria-current="page"` on the respective
  link — PASS.

## Unit test (Deliverable 2)

`tests/unit/v1-ux01-publishing-links.test.tsx`: 5/5 pass. For both
the lean floor and `RENEGADE_MODULES=all` (registered sets derived
from the real `registeredPayloadDomains` + `gatePayloadRegistrations`
+ `parseEnabledModules` machinery): every PublishingLinks href
resolves to a known route (Payload view paths from the built config +
`/admin/collections/<slug>` for registered collections + the frontend
route list), and each of the 11 module-gated links is present iff its
collection is registered. The two profiles differ on gated
collections, so the iff checks are load-bearing.

## Run history & surprises

- Run 2 was poisoned by a transient Turbopack Google-Fonts fetch
  failure (every frontend route 500'd); fonts are reachable and later
  runs were clean. Run 3 timed out on dev-compile latency; run 4's
  false "guided-setup served to signed-out" was a loading-state
  marker ("Loading your sites…" contains "your sites") — the matrix
  now polls for decisive content markers per route. The (a2) click
  leg took four attempts to read correctly: the click starts a real
  navigation, which destroys the evaluating JS context mid-call and
  was misrecorded as failure three times before the poll was made
  navigation-tolerant.
- Final tallies on the final spec: full-suite run = 4 passed /
  1 failed (the (d) capabilities count above); the corrected (a2)
  and (b) were re-run green afterward ((a2) 1/1, (b) 1/1), and (c)
  green in its own run. Unit 5/5. Repo typecheck exit 0. Prettier
  clean on both new test files.
- NOT RUN: moderated tree testing / any human-participant method
  (by design — no participants). Nothing else outstanding.

## Lead addendum (after Worker B's runs)

Two lead actions followed from the verdicts above, and the browser
spec was re-run in full afterward (see UX-01 RESULT.md for the final
tallies):

1. **The five shadowed Payload view registrations were removed**
   (`src/payload.config.ts`: workflow, releases, emailComposer,
   audience, telemetry). The frontend pages render the same
   components, so no surface changes; the rc1-02c expectation
   (`tests/rc1-02c/verify-02c.ts` requiredViews) was updated in the
   same delivery.
2. **Assertion (d)(i) was refined to the label-keyed UXF-038
   contract.** The defect was the verbatim duplicate "Capability
   Center" / "Security" entries; the second capabilities href is the
   documented "Themes (in Capability Center)" deep link (GUI-06C),
   a differently-labeled task link kept for theme discoverability.
   The assertion now requires exactly one "Capability Center" entry,
   exactly one "Security" entry, and that any /admin/capabilities
   href beyond the entry is the Themes deep link. This is a contract
   correction based on the rendered evidence, recorded here rather
   than silently weakening the check.
