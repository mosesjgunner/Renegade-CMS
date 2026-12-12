# SITE-04 CE-04 — RESULT

**Packet:** CE-04 — destructive editor, layout and persistence testing
(validation lane; the battery is the deliverable).
**Base:** main `75f67e1b` (merge of PR #296). **Branch:**
`v1-site-04-ce04-destructive-battery`. One parked local commit; no push,
no PR.
**Verdict:** the battery is built and green on the integration surface;
the PX-era browser journey is green end to end; the D10 composition
attack is green except three legs that fail against the product and are
filed as defects CE04-02/03/04 (kept as `test.fail()` tests so the fix
lane inherits a tripwire). One further defect (CE04-01) is pinned by an
assertion in the integration battery. **No product code was changed in
this lane.**

## Target honesty (read first)

The browser specs were designed for the PRE-03 pattern (Playwright
against the production standalone build). **The production build is
NOT RUN in this lane**: four attempts died — one to a VM replacement
mid-build, three to kernel OOM kills on the shared rig (next-build RSS
measured at 4.4 GB and climbing while peer lanes held the rest of the
8 GB machine; one webpack attempt exited 137). The specs therefore ran
against the strongest available honest target — the **dev server**
(`E2E_WEB_SERVER_COMMAND='npx next dev -p 3110 -H localhost'`), same
Playwright harness, same fixtures, same assertions, with navigation
budgets widened for first-hit route compilation. Everything the specs
assert is application behaviour (builder flows, save/publish semantics,
public rendering, interaction runtime); nothing asserts a
production-bundle property. Bundle-level proof remains with
PERF-15/CE-06 on the frozen candidate.

## Battery results per matrix row

Integration battery — `tests/integration/site04-ce04-destructive-battery.integration.test.ts`,
dedicated `ce04_release_acceptance` DB (195/195 migrations):
**7/7 PASS** (final post-format run: `ce04-battery-final.log`).

| Row                            | Verdict          | Evidence                                                                                                                                                                                                                                                                                                                   |
| ------------------------------ | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D01 duplicate submissions      | PASS             | Replayed publish + concurrent double-save advance state exactly once; the loser gets 409; content lands nowhere twice.                                                                                                                                                                                                     |
| D02 stale editor state         | PASS             | Stale-tab PATCH refused with the current revision named; nothing overwritten. Browser leg: second-context save raises 'Save conflict', 'Keep my edits for an explicit save' preserves the local work, explicit save lands.                                                                                                 |
| D03 severed/invalid saves      | PASS             | Validation-failed save changes nothing and releases the write lock. Browser leg: route-aborted PATCH leaves the stored revision unmoved; the un-severed retry lands.                                                                                                                                                       |
| D04 session attacks            | PASS             | Forged, missing, and revoked passkey sessions all refused 401 at the route boundary. Browser leg: edits survive a mid-edit refresh (stored draft or live editor state — the invariant is asserted, not the mechanism).                                                                                                     |
| D05 publish interruption       | PASS (scoped)    | Malformed-body and refused publishes leave the previously published state whole; a later well-formed publish completes. This proves publish _interruption consistency_ only; the app/worker-restart leg is covered by the jobs-plane fault suite (`rc415-jobs-webhooks-faults`) and was NOT re-run here.                   |
| D06 oversized/hostile payloads | PASS             | 413 pre-parse refusal on the oversized body; a 200 KB title stores whole; cyclic interaction targets render safe (no runaway).                                                                                                                                                                                             |
| D08 dependency deletion        | PASS with defect | Deleting a linked pattern degrades gracefully (explicit `patternUnavailable` — "The linked pattern is not available on this site."); the page's own content survives both deletions and the public document still renders. Deleting referenced **media** does not degrade — see CE04-01, pinned by assertion in this test. |

Browser journey — `tests/browser/site04-ce04-px-era-journey.spec.ts`
(dev-server target, see above): **PASS** (final combined run:
5 passed across both browser specs, 5.7m). Builder opens on the
PX-era layout; hero edited; draft saved; severed save recovered;
conflicting save resolved without losing either side's work; publish
via 'Publish Live' → 'Review publication' → 'Confirm publish';
anonymous public render verified (edited title present, tabs switch,
popup opens from its PX-06 interaction with body visible, query list
shows real stories, no `data-query-state="sample"` anywhere);
reduced-motion context shows the reveal content; JavaScript-off
context serves all panels and story titles in server HTML. This
closes the CX-00 ledger's SITE release-blocker #1 (no browser test
drove the PX-02..09 surfaces end to end) on the dev target; the
production-target re-run belongs to the final gate.

D10 composition — `tests/browser/site04-ce04-d10-composition.spec.ts`:
**main test PASS; three defect legs FAIL against the product, as
designed** (kept as `test.fail()` tests). Passing legs: global sticky
bar renders and dismisses; nested section renders; top-level content
carousel renders real slides and its Next control advances the
track; viewport-enter reveal becomes visible and no infinite
animation is left running; popup opens from its interaction, focus
lands inside the dialog, Tab stays trapped, Esc closes; mobile
(375px) popup flow works; reduced-motion and JS-off fallbacks serve
the full composition. Failing legs are CE04-02 (sticky), CE04-03
(nested query), CE04-04 (long string) below.

| Row                        | Verdict                                                                                                                                                                                                               |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D10 combined composition   | PASS with defects CE04-02, CE04-03                                                                                                                                                                                    |
| D11 hostile content shapes | PARTIAL — honestly-empty query list PASS (explicit `data-query-empty` state, custom empty message, no sample masquerade, in both the D10 page and its JS-off render); long unbroken string FAIL = CE04-04             |
| D12 / D18                  | NOT separately exercised — no distinct legs were built for these rows in this packet; the journey's reduced-motion / JS-off legs touch their fallback territory incidentally and are not claimed as D12/D18 evidence. |
| D17 provisioning           | BLOCKED upstream (CE-00); out of scope, not run.                                                                                                                                                                      |

## Defect ledger (feeds CE-08)

### CE04-01 — Deleted media asset leaves a dead image on published pages

- **Severity:** moderate-low. **Owner:** media/presentation surface
  (PX-05-era media composition / MediaAssets collection).
- **Reproduction:** publish a page whose `publisher.image` block
  references a media asset; delete the asset; render the published
  page through the real public path. The render still emits
  `/media/<id>` — a broken image, with no unavailable-state notice.
- **Evidence:** `publisher.image` has no composition resolver in
  `src/modules/presentation/public-queries.ts` (resolvers exist for
  gallery/form/embed/video/audio/carousel/hero-media/playlist/
  query-item/product-carousel/portfolio-grid), and the MediaAssets
  collection has no referenced-deletion guard (contrast the taxonomy
  collections' `refuseReferencedTaxonomyDeletion`, and the pattern
  side of this same battery, which degrades with an explicit
  reason). The D08 test pins the current behaviour by assertion so
  the fixing lane must update the pin deliberately.

### CE04-02 — Sticky header navigation does not stick on published pages

- **Severity:** moderate. **Owner:** frontend shell composition /
  SITE-02 header-nav (PX-02 surface).
- **Reproduction:** publish a global header layout with
  `publisher.header-nav` (`sticky: 'sticky'`) and any page with
  scroll depth; scroll 1500px. The nav's viewport y moves from 89
  to −1411 — it scrolls away completely.
- **Evidence:** the nav does carry `data-sticky="sticky"` and
  computed `position: sticky` (`.rg-header-nav[data-sticky='sticky']`
  in the starter theme), but the shell wraps each global-region
  block in a `<section>` only as tall as the header itself (~88px);
  a sticky element cannot travel outside its parent's box, so the
  setting is structurally defeated by the composition. Probe +
  dedicated `test.fail()` test in the D10 spec.

### CE04-03 — Query-driven blocks nested in containers never execute their query

- **Severity:** moderate-high. **Owner:** PX-08 public query
  hydration (`src/modules/presentation/public-queries.ts`).
- **Reproduction:** publish a page with a `publisher.query-list` (or
  content-carousel / article-list / article-grid / feature-grid /
  event-list) nested inside a `publisher.section`'s children, with
  matching published content on the site. The block renders its
  empty/sample shell — zero results — while the identical block at
  top level renders the content.
- **Evidence:** `hydratePublicQueries` iterates only the top-level
  blocks of each slot and never descends into container `children`
  (the composition hydrator, by contrast, does walk children).
  Browser evidence: the D10 carousel nested in a section rendered
  its heading and no slides with three published stories on the
  site; the same carousel at top level renders and paginates.
  Dedicated `test.fail()` test in the D10 spec.

### CE04-04 — Long unbroken strings overflow published pages horizontally

- **Severity:** low. **Owner:** starter theme CSS (presentation).
- **Reproduction:** publish a `publisher.rich-content` block whose
  body is a 228-character unbroken string (the pasted-URL case).
  At a 1280px viewport the page overflows horizontally by 909px;
  the same page without the string, and a carousel-only page,
  measure 0. The theme applies `overflow-wrap: anywhere` to several
  components but not to rich-content body copy. Dedicated
  `test.fail()` test in the D10 spec (1280px and 375px).

## Harness notes (not product defects)

- Browser-spec teardown removes fixture content by direct SQL in
  dependency order (calendar audits → revision records →
  article-keyed rows → `article_family_content` → `content`):
  API deletion is refused once revision history exists, archived
  records still block site deletion under the hierarchy guard, and
  `article_family_content.content_id` is NOT NULL with
  ON DELETE SET NULL, which makes a bare content delete fail on
  any published story. Recorded here so future browser specs reuse
  the recipe instead of rediscovering it.
- Two fixture-shape corrections during assembly (validator rejects
  unknown properties — `variant` is not a field of
  `publisher.popup`/`publisher.section`; a text locator for the
  popup trigger collided with its own body copy) were harness bugs,
  fixed in the specs, and are not product findings.

## Gauntlet (final tree)

- Base fixture suites before assembly: SITE PX-01..09 + RC4-03
  a11y — 510/510 PASS on base `75f67e1b`.
- Full unit suite: **511 files / 4387 tests PASS** (unaffected —
  this lane adds no unit-scope files).
- Integration battery: **7/7 PASS** (post-format re-run).
- Browser specs (dev-server target): **journey PASS; D10 spec
  PASS** (4 tests: composition green + 3 expected-failure defect
  legs). Combined final run: 5 passed, exit 0.
- Typecheck (4096 MB heap): **zero errors**. Lint on touched
  files: **clean**. Repo-wide `format:check` (pinned Prettier
  3.6.2): **PASS**.
- `check:privileged-calls`: **PASS** — test-only changes move
  nothing; the 627-key baseline is unchanged (the single
  ratchet-down candidate it reports is pre-existing on the base).
- NOT RUN: production build (see Target honesty); PRE-03 control
  spec (the harness pattern was followed and the journey supersedes
  it for the PX-era surface; not re-run in this lane); D05
  worker-restart leg (covered by rc415, not re-run); D12/D18
  distinct legs; D17 (blocked upstream).
