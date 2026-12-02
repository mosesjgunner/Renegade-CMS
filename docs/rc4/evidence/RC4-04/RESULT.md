# RC4-04 — Publishing, SEO, Themes & Website Generation — RESULT

Pass: RC4-04 (Wave 2, first domain pass). Base: fresh GitHub main
`d1feccd` (PR #165 merge). Branch: `rc4-04-publishing`. One PR,
owner's merge tap.

Scope: RC4 ledger rows 1–11, all target E3. Launch state on fresh
main: #1–#9 E2, #10 NOT VERIFIED, #11 E1; all rc4_status NOT RUN.

Per RC4-00 discipline, RC3 exit levels do not change in a pass;
progress is expressed via rc4_status + evidence. All eleven rows move
to IN PROGRESS with evidence = this RESULT (deciding journeys run and
green; the E3 level claim itself is the RC4-16 exit audit's to make).

## Per-area verdicts

1. Core CMS / Publishing — deciding journey GREEN on existing
   machinery (no product change). tests/integration/
   rc404-publishing-journeys: draft→edit→approve→publish→public
   readback (loadPublishedArticleByPath, the [...path] resolver)→
   unpublish→readback rejects. Unauthorized draft reads rejected for
   no-grant staff, other-site staff, anonymous; positive control
   (site staff reads) passes.
2. Advanced publishing — GREEN on existing machinery. Book chapters
   inserted 3,1,2 read publicly in order 1,2,3, draft chapter
   excluded; embargoed item unreachable before slot via scheduler
   path, published at slot with citation in readback; scheduled
   release reconciles {success, published}.
3. Taxonomy & relationships — GREEN on existing machinery. Create/
   rename/reparent proven with linked-content readback; cross-site
   term reference rejected (/same site/), cross-site parent
   rejected, parent cycle and self-parent rejected, hierarchy
   untouched after failed cycles.
4. Search & discovery — GREEN on existing machinery. Corpus 213
   docs: relevance-crafted doc ranks first; pagination walks 7-hit
   set in 3 pages, no repeats; edit/unpublish/delete reflected;
   draft, unlisted and foreign-site docs never appear (foreign doc
   searchable from its own site). Measured p95 (30 samples of
   querySearchProjection): warm median 38.6ms / p95 66.8ms; cold
   run median 229.7ms / p95 364.7ms; pre-stated bound 1000ms.
5. Complete SEO — GREEN on existing machinery. Metadata + canonical
   via discoveryToMetadata; JSON-LD parseable (WebPage + Article);
   sitemap includes published, excludes noindex + draft; redirect
   resolves 308 legacy→showcase; broken internal link produces
   DISC-05-INTERNAL-LINK-UNREACHABLE + persisted open quality
   issue; noindex negative asserted (robots index=false + sitemap
   exclusion). One planned leg dropped with reason: a
   missing-description finding is unplantable — the description
   fallback chain (body-derived → site default) always fills it.
6. Unified Site Quality Center — GREEN on existing machinery. Scan
   over a book with invalid canonical produces publication_blocking
   issue with remediation + repairUrl; repair via normal write path
   - rescan resolves the row; non-operator staff read 0 issues and
     are rejected creating scans; cross-tenant queueQualityScan
     rejected; rendered audit maxPages:1 skips other pages with the
     cap reason recorded.
7. Grammar & editorial intelligence — proof on the SHIPPED Harper
   engine only (owner call #2 untouched; no engine change). Fresh
   corpus authored for this pass: 170 sentences (140 errors: 20 × 7
   types; 30 clean controls). Measured detection: spelling 20/20,
   article misuse 20/20, capitalization 20/20, punctuation 9/20,
   homophone 6/20, subject-verb agreement 4/20, comma splice 1/20;
   overall 80/140 = 57.1%; clean false positives 2/30 = 6.7%.
   Workflow proven end to end: reject leaves text byte-identical;
   accept applies as a new draft revision; undo restores original.
   Finding: no engine-limits disclosure existed anywhere in the
   grammar surface — added GRAMMAR_ENGINE_LIMITS + module docs in
   src/modules/editorial/grammar.ts (additive, no behavior change).
8. Theme engine — GREEN. Journey over the lifecycle machinery:
   draft with tokens → owner-only preview resolves draft while live
   site + intruder do not → per-viewport render proof (mobile omits
   hidden block incl. nested column child; desktop includes) →
   activate → rollback restores prior active configuration by deep
   equality, audit rows asserted. Unsafe packages REJECTED
   explicitly: script asset and path-traversal asset throw in
   validatePackage; on-disk package with undeclared payload file is
   incompatible and cannot be drafted, state unchanged.
9. Visual page builder — GREEN. Hero + nested columns page saved →
   reload block-for-block equal → draft invisible anonymously →
   publish → PublicLayout readback renders hero + both nested
   bodies; anonymous read withholds staff-only blocks. Unsafe block
   (<script> in props) REJECTED at validateLayout, publishLayout
   and the collection beforeChange gate (rejected, not sanitized).
   Anonymous update rejected; stored blocks intact.
10. Adaptive template conversion — the deciding journey RAN for the
    first time, against a real source template. WordPress leg:
    Twenty Twenty-Five v1.5 (wordpress.org zip sha256 f333ce53…;
    1M+ installs), text subset vendored byte-for-byte (verified by
    diff against the official extraction). New converter
    src/modules/portability/legacy-migration/wordpress-theme.ts
    layered over the S2-12 block converter (untouched) + staging/
    rollback seam wordpress-theme-apply.ts. Over the 15 real
    template/parts files: 89 regions — 50 approximated, 31
    dropped-empty, 8 unsupported, unaccounted 0. Tokens via
    validateTokens: canvas #ffffff, ink #111111, surface #fbfaf3;
    accent-1 #FFEE58 NOT mapped (1.19:1, fails the native 4.5:1
    gate; measured and reported), accent carries accent-3 #503aa8
    (8.36:1); contentSize 645px exceeds the native bound, reported
    not-mapped. Journey (integration): convert → stage 15 draft
    layouts + manifest → layouts validate as native → a staged
    block edited via Payload update and re-read intact → reference
    parity (every wp:pattern/wp:template-part slug resolves or is
    reported) → rollback removes all 16 staged records, theme state
    equals prior snapshot. Honest limits: TT5 templates contain
    zero literal visible text (all copy lives in PHP patterns), so
    text parity is vacuous and reference parity is the substantive
    proof; the 94 PHP pattern files and 32 style variations are
    listed not-converted with reasons; token draft is staged, NOT
    activated (the lifecycle drafts installed packages only) —
    activation wiring is future work, stated plainly. Joomla leg
    (separable, staged last): Cassiopeia 5.4.12 (joomla/joomla-cms
    tag, vendored byte-for-byte) parser
    src/modules/portability/legacy-migration/joomla-cassiopeia.ts:
    18 positions from templateDetails.xml, all 16 rendered
    positions enumerated from real jdoc statements, mapped to
    native slots (header/announcement/main/sidebar/footer; debug +
    error positions honestly unmapped). Accounting over the real
    fixture: 312 constructs — 1 converted, 149 approximated, 162
    unsupported, unaccounted 0; unsupported names the real PHP and
    jdoc head/message constructs. The leg deletes cleanly (module +
    test + fixture dir) without touching the WP leg.
11. Starter-site generator — GREEN on existing machinery (no
    starter-source change). Fresh install of publication-community
    renders browsable through the real PublicLayout (masthead, hero,
    Recent Dispatches, first article via article-list hydration);
    article + page read via loadPublishedArticleByPath with
    non-blank bodies. Cancellation: an install onto a non-empty
    site is refused by the product's own empty-site guard inside
    the provisioning transaction — after refusal, row counts
    unchanged, none of the starter's staged storage keys exist,
    recipe-run journal records failed with staged keys retained
    for reconciliation. Idempotent re-install returns the prior
    outcome with stable counts.

## Guardrails held

- No grammar-engine change (call #2). No standing flip, no
  import-collision default change, no license text touched.
- No new required SaaS anywhere in the pass.
- Site stays website-level; nothing adds a per-post site field.
- Fixtures are real packages, byte-for-byte; .prettierignore gained
  the two fixture dirs with a provenance note (the podcast-fixture
  precedent) so the format gate preserves their bytes.

## Verification

Local gauntlet = the CI job's own stages (src/scripts/verify-release.ts
order) against local acceptance databases at stock PostgreSQL defaults
(16.15, max_locks_per_transaction=64, max_connections=100), run on the
final tree (the five slice commits + ledger/evidence/prettierignore):

- Fresh migration acceptance: PASS
- Fixture seed: PASS
- Upgrade migration acceptance: PASS
- format:check (repo-wide): PASS — after adding the two vendored
  fixture dirs to .prettierignore (byte-preservation precedent);
  before that change the only failures were the 42 vendored fixture
  files themselves.
- lint (eslint --max-warnings=0): PASS
- typecheck: PASS
- Unit: PASS — 383 files / 3,247 tests (baseline 380 / 3,221 at
  d1feccd; +3 files / +26 tests are this pass's, reconciling exactly:
  wordpress-theme 9, joomla-cassiopeia 15, grammar-corpus 2).
- Integration (full suite): PASS — 141 files passed / 5 skipped
  (146), 814 tests passed / 14 skipped, 0 failures. All five new
  rc404 journey files green inside the full run (28 tests), not only
  solo: publishing 5, discovery 11, presentation 6, template
  conversion 1, starter 5.
- check:rc4-ledger: PASS (MD and CSV consistent, CRLF preserved).
- Production build: NOT RUN to completion locally — OOM-killed at
  the optimization stage twice on this tree and once on a pristine
  d1feccd control tree at the identical stage; the box's 6 GB cell
  cap is below this build's peak (prior passes record the same
  limit). The build is CI's job on this delivery, stated plainly.
- Smoke and browser journeys: NOT RUN locally (both require the
  production build). Expected CI board state: the browser stage
  carries main's pre-existing, still-unnamed journey failures
  (repair round 3 is a separate track); this pass adds no browser
  specs and no failures of its own — its scope is proven by the
  unit + integration stages above. Any NEW failure on the PR board
  is this pass's to answer for.

Machine-readable per-area results: results.json beside this file.
