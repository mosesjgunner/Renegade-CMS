# RC4-01 — Security Spine: Result

Pass: RC4-01 (security spine, RC4 Wave 1). Base: `main` at
`364fb0d89fb83e060f3dc9902d2a45c37e94dbb9` (RC3 shipped + PR #158 +
PR #159 + the owner's README revision). Branch:
`rc4-01-security-spine`. Date: 2026-11-29.

Scope fences held: no license text changed; the member-standing
enforcement default was NOT flipped (owner call #4); no
Neo4j/grammar/import-collision decisions touched; no RAI work; no new
features — proof and repair of the existing security posture only.

## 1. Tenant isolation — the origin-gate verdict (closes the A01 question)

**Verdict: the tests were wrong; the product gate is correct.** The
Creator Studio origin gate (`submissionActor` in
`src/modules/creator-studio/submission-http.ts`, via `samePublicOrigin`
in `src/modules/public/site-scope.ts`) requires a modifying request's
`Origin` to equal the host-resolved site's configured canonical origin.
That is the correct behavior to demand, and it is pinned by
`tests/unit/creator-studio-origin.test.ts` (absent / `null` / foreign /
port-mismatched origins are refused before member resolution; the
configured origin with a valid CSRF token resolves the actor): 2/2.

The three flows stopped at the gate at the CRE-16 baseline (668 passed
/ 3 failed) were:

1. cre02 test 1 — batch persistence, chunk recovery, publication
   gating, invalid-source rejection (contains the cross-member
   submission check whose expected 404 was masked by the gate's 403).
2. cre02 test 2 — gallery/theater/room binding to canonical
   destination and audience.
3. cre06 test 1 — channel-video import with outsider detach/sync
   checks (their 404s were likewise masked).

Root cause: the cre02/cre06 integration harnesses built write requests
with **no `Origin` header at all** — something no browser ever does —
while their fixtures already registered the site origin as the site's
canonical origin (the production configuration). The repair landed
before RC4 in `fe74cbb` (PR #144, CRE-16): the two test helpers now
send `Origin: <site origin>` on writes (+3 lines each); the gate was
untouched and **no assertion was weakened** — the cross-member
expectation stayed 404 and is now genuinely reached. RC4-01 verified
the diff and the behavior on the baseline tree rather than re-fixing
what was already fixed.

Dynamic proof added by this pass
(`tests/integration/rc401-creator-studio-isolation.integration.test.ts`,
3 tests, real magic-link member sessions, two seeded sites, real HTTP
route handlers): the attacker is a fully credentialed creator **on
site B** aiming at site A's objects over A's host **and A's canonical
origin**, so the gate passes and every denial is downstream of it. A
gate-discrimination control proves the distinction: the same
cross-tenant write with a foreign origin returns the gate's 403
("Request origin is not allowed."), while with the correct origin it
returns the downstream 404 / authorization denial.

- Portfolios / creator projects: B-creator read 404, export 404,
  overwrite-save 404, list 403 (authorization, not the gate); A
  co-creator read 404, list excludes the project; owner controls 200;
  stored title verified unchanged.
- Media-edit projects: B-creator read/save 403 from the edit
  authorization check; A co-creator read/bundle-export/save 404, list
  excludes; title unchanged.
- Submissions: B-creator create on A denied past the gate with **zero**
  upload-session rows created; status read 404; chunk PATCH 404;
  owner status control 200.

This closes the CRE-16 exit report's open item 1 (portfolios and
capture/editor surfaces had no dynamic cross-site test). CRE set run
solo on this tree: cre00 + cre01 + cre02 + cre06 + cre14 + the new
file = 12 passed, 1 skipped (cre02's browser test is env-gated on
`CRE02_BROWSER_ORIGIN`, as at RC3 exit).

## 2. Two-site adversarial isolation beyond Creator Studio — one RED, found and fixed

Suite: `tests/integration/rc401-tenant-isolation.integration.test.ts`
(35 tests, seeded two-site world, real passkey operator sessions and
real magic-link member sessions; REST, GraphQL and Payload Local API
paths; every denial paired with a no-side-effect assertion).

**RED (fixed in this pass): cross-tenant publication binding on
content create.** A site B admin could create a `content` record on
site B bound to a **site A publication** — creation succeeded where it
had to be denied. Root cause: the `content` collection carried no
tenant-boundary hook; its create access validates the record's own
`site` only, while the taxonomy collections already validate that the
`publication` relation belongs to the same site via
`enforceSiteTenantBoundary`. A foreign key alone cannot enforce a
tenant boundary; that is exactly the gap the hook exists to close.

Fix (this pass):

- `src/collections/Publishing.ts` — the `content` collection's
  `beforeChange` chain now leads with
  `enforceSiteTenantBoundary([...])` covering its site-bound
  relations: `publication`, `space`, `parentPage`, `heroMedia`,
  `collections` (albums), `sections`, `categories`, `topics`, `tags`,
  `series`, `relatedContent`, `relationships`. Because the hook merges
  the previous and incoming documents, it guards updates as well as
  creates. `owner` (a member — one install-wide identity under model
  C) and the `authors` array (author records are install-level people
  with no `site` field) were examined and are correctly outside this
  boundary.
- `src/collections/canonical-shared.ts` —
  `enforceSiteTenantBoundary` now validates **every element** of a
  has-many relation instead of silently skipping arrays (previously a
  relation list could name a has-many field and get no enforcement).
  Single-value behavior, error messages and the
  `skipTenantBoundary` context opt-out (used only by the
  upgrade-migration verifier) are unchanged.

**Enforcement fallout, resolved in this pass.** The first full
gauntlet run failed 9 integration tests across 8 editorial files —
every one with this hook's refusal. Investigation (including a live
probe of the seeded database) showed the hook was right and the
fixtures were wrong: those suites paired an **unscoped** publication
lookup (slug `main`, or simply the first row) with an independent
site lookup, and in the shared acceptance database — which holds
dozens of seeded worlds, most with a `main` publication — the
unscoped lookup returns another world's publication. The suites had
been creating cross-site content all along; nothing had ever checked
coherence. (The taxonomy suites never hit this because the taxonomy
hook has always enforced the same invariant, so their fixtures grew
up scoped.) The affected fixtures now scope their publication (and,
where they feed content, taxonomy) lookups to the site under test:
`editorial-acceptance`, `media-acceptance`, `flow-00`, `flow-03`,
`rc03-core-orchestration`, `rc03-restart-recovery`,
`editorial-transaction-boundary`, `rc318-media-desk`,
`rc318-video-live`. No assertion in any of them changed. One
deliberate exception: `rc317-editorial-depth` manufactures a
cross-site `relatedContent` binding to prove published readback
filters it out — that write now goes through the hook's sanctioned
system opt-out (`skipTenantBoundary` context, the same channel the
upgrade-migration verifier uses), keeping the read-guard proof
intact while principal writes are refused at write time.

CI round 1 exposed two more instances of the same latent class that
local ordering had masked: `sitemap-projection-parity` grabbed ANY
media asset in the database (unscoped `limit: 1`) as a hero image — on
CI's fresh database that asset belonged to another world, and the hook
refused the binding (`heroMedia must belong to the same site as this
record`). The fixture now scopes the asset lookup to the test's site
and creates an asset on that site when none exists, so the hero leg
always runs. `rc317-editorial-depth` already pinned its publication by
site but left its section/category/tag slug lookups unscoped; they are
site-pinned now as well. A final sweep for the class (unscoped
first-row grabs of every hook-covered relation — publications, media,
sections, categories, topics, tags, series, albums, spaces — feeding
content writes) found no further instances. Both repaired files pass
locally (15/15); CI round 2 is the arbiter.

After the fix the suite runs **35/35**: content read/write/delete and
create-on-A denied across Local API and REST with records verified
unchanged; GraphQL hides A's draft from B and from anonymous; spaces
denied on Local API and REST for B admin and for member sessions;
private media file route returns 404 to anonymous, member B and site
B staff, and 200 byte-exact to site A staff; cross-site media attach
refused in both directions with the target verified still empty;
active-site switching denied cross-site (403 both directions, forged
active-site cookie does not take effect).

Not reached (named, not faked): worker/job, export and cache paths —
the seeded-world harness exposes no per-principal probe for them, and
no existing integration pattern drives them adversarially. Member
self-serve posting into spaces has no production write path today
(the A-04 gap: space posts are staff-placed), so member space legs
prove REST and operator-surface denial rather than a member write.

## 3. Security review sweep

Full text: `SECURITY-REVIEW.md` in this directory. Headline: **no
further RED.** The tenant boundary (with the §2 fix), per-site
sanctions, AES-256-GCM credential encryption (fail-closed in
production), and the outbound-fetch boundary are materially enforced.
Staff auth is passkey-only (local strategy disabled), sessions are
server-side revocable; magic links are hashed, single-use and
transaction-locked; one hardened SSRF boundary
(`src/modules/core/external-boundary.ts` — DNS pre-check, socket-level
pinning, redirect re-validation) covers every user-influenced fetch,
and every raw `fetch` in the codebase was traced to a fixed,
operator-configured or self destination. The egress inventory (what
leaves the box, to whom, under what gate) is tabulated in the review;
no third-party analytics egress exists.

YELLOW findings (hardening, recorded with severity):

- Y-1 — public-write rate limiters are process-local; the subscribe
  limiter keys on the caller-supplied `x-forwarded-for` value.
  Disposition: operator-guide/edge documentation item; community
  member writes are already keyed by member id.
- Y-2 — member session lifetime is 30 days with no idle timeout
  (revocation story is complete). Owner-visible tradeoff.
- Y-3 — member CSRF cookie is JS-readable by design (double-submit);
  the session cookie itself is HttpOnly. Note only.
- Y-4 — the one-time bootstrap setup token is printed to server logs
  (intentional operator handoff; single-use, 15-minute expiry).
  Operator-guidance item.
- Y-5 — **FIXED in this pass:** the public forms endpoint keyed its
  120/min rate bucket on the constant `'public'`, so one caller could
  exhaust a form's whole budget for everyone. It now keys per client,
  as the subscribe route does
  (`src/app/(frontend)/api/forms/[formId]/route.ts`).

DESIGN items for the owner (no action taken): D-1 the standing
enforcement flip (§4); D-2 the three inconsistent meanings of the
`restricted` member status (§4, G-10); D-3 four separate
credential-encryption env keys, of which only the AI keyring supports
rotation — consolidate or document, owner's call.

## 4. Member-standing behavior map (model C vs the code today)

Full text: `STANDING-MAP.md` in this directory. **14 gates
inventoried: 7 conform to model C, 2 partial, 5 gaps.** The
moderation half conforms — per-site sanctions (the strongest per-site
gate in the system), per-site moderator authority, room audiences
derived from standing, and creator/space gating that is stricter than
C (standing row + explicit capability grant + site opt-in). The
participation half does not:

- G-03 (core): the community write policy checks authentication,
  global member status and per-site sanctions — **no joined-standing
  lookup exists anywhere in the comment/thread/reply write path**,
  and the policy context type has no standing field at all.
- G-04 (enabler): actor resolution surfaces standing only as
  moderator roles, never plain joined state.
- G-05: `postingStandingDecision` hard-codes
  `enforcementEnabled: false` — the seam for the owner's flip
  (call #4) exists; this pass did not touch it, per the fence.
- G-11 (compounding): profile-report targets resolve through the
  standing row, so never-joined posters — admissible because of G-03
  — cannot be reported; the RC2-DEBT-19 hole persists for exactly
  that population. Closing G-03 closes G-11 by construction.
- G-12: group join does not check site standing (`hasSiteStanding`
  exists in the same file, used only for listing visibility).
- G-10: `restricted` means three different things across sign-in,
  groups and community policy (see D-2).

Characterization tests pinning today's behavior:
`tests/integration/rc401-standing-map.integration.test.ts` (7 tests,
pure policy-layer pins, labelled characterization — not model-C
assertions), run 7/7 alongside the existing standing-preview unit
pins (2/2). The gap is recorded precisely; enforcement remains the
owner's word.

## 5. Public routes × principals matrix

Full text: `ROUTES-MATRIX.md` in this directory. **34 route groups
covering all 316 route handlers and 89 pages** under `src/app`,
principals anonymous / member / member-own-site / staff /
admin-grant. Every cell is code-traced to its guard evidence; the
deep rows (content, spaces, media, admin APIs) are additionally
verified dynamically by the §2 suite. Cross-cutting results: the two
identity systems are correctly disjoint (a member session never
yields staff access; a staff session reaches community identity only
through an explicitly linked member record); admin authorization is
grant-based and site-scoped, not role-based; token surfaces
(member feeds, previews, subscriber links, webhooks, setup) are
uniformly capability-grade. The one expected-access anomaly in the
matrix is the standing gap of §4 — participation, not data
isolation. Nine small API families in one row were traced at family
level rather than per-handler; that row is flagged in the matrix as
the follow-up if any of those families gains new write surface.

## 6. Regression tests added by this pass

- `tests/integration/rc401-creator-studio-isolation.integration.test.ts`
  — 3 tests (§1).
- `tests/integration/rc401-tenant-isolation.integration.test.ts`
  — 35 tests (§2); the publication-binding leg failed before the fix
  and passes after it.
- `tests/integration/rc401-standing-map.integration.test.ts`
  — 7 characterization tests (§4).

## 7. Ledger movement

Per the RC4-00 gate discipline (levels are the pinned RC3 exit record
and do not change; progress is expressed via status + evidence):

- **#65 Roles & permissions → IN PROGRESS**, evidence this RESULT:
  the principals matrix is built and the cross-site object-denial
  legs are dynamically proven; the worker principal and the full
  field-level matrix are not yet dynamically proven.
- **#71 Multi-tenancy → IN PROGRESS**, evidence this RESULT:
  single-install multi-site isolation is dynamically proven for
  content, spaces, media, admin surfaces and Creator Studio across
  REST, GraphQL and the Local API, including the §2 boundary fix;
  worker/export/cache paths remain unproven (§2).
- **#67 Privacy & data governance — deliberately NOT moved.** This
  pass's security review covered its credential/egress slice, but its
  deciding journeys (consent, export/delete, legal hold, access
  audit) were not run; claiming movement would be relabeling.
- `npm run check:rc4-ledger` passes with these updates (MD and CSV
  edited consistently; CRLF preserved in the CSV).

## 8. Verification (gauntlet + CI)

Local gauntlet = `npm run verify:release:checks` (the CI job's own
script) against the local acceptance databases, in CI order. Three
runs were needed; the record is kept whole:

- **Run 1** — stages 1–8 passed (fresh migrations, fixture seed,
  upgrade migrations, format, lint, typecheck, unit **376 files /
  3,048 passed**). Integration: 9 failed / 766 passed / 19 skipped —
  all 9 from the new boundary hook refusing the incoherent fixture
  records described in §2. Fixtures fixed; no product change resulted
  from these failures.
- **Run 2** — killed mid-integration by a full VM replacement
  (stages 1–7 + unit green in the log before the cut; the partial
  integration stage is not counted as a result).
- **Run 3** (after environment recovery) — fresh migrations ✓,
  fixture seed ✓, upgrade migrations ✓, format ✓, lint ✓,
  typecheck ✓, unit **376 files / 3,048 passed** ✓, integration
  **139 files: 784 passed / 10 skipped / 0 failed** ✓ (784 = the
  RC3-exit 739 + this pass's 45 new tests: 35 + 3 + 7).
- **Production build + boot smoke — not completed locally.** The
  build died silently at the optimization step twice (once inside
  run 3, once re-run solo), the documented out-of-memory signature
  on this 6 GB-capped box, with no compile error emitted; the smoke
  stage depends on that build output. Both stages are therefore
  arbitrated by the PR's GitHub CI run, which executes the identical
  `verify:release` script on the runner. Typecheck passing on this
  exact tree (stage 7, run 3) bounds the compile risk; the result
  below records the CI outcome.

CI (PR #160, job `verify` = `npm run verify:release`, all stages
including production build and boot smoke):

- **Round 1** (head `fed7128`) — FAILED in the integration stage:
  `sitemap-projection-parity` bound an unscoped first-row media asset
  as heroMedia and the new hook refused it (see §2). A genuine catch
  by the boundary, in a fixture; fixed on the branch, with
  `rc317-editorial-depth`'s unscoped taxonomy lookups site-pinned in
  the same follow-up after a completed sweep for the class.
- **Round 2** (head `9c07b8a`) — **SUCCESS in both runs** (push and
  pull-request events), completed 2026-11-29T22:25Z. The full
  pipeline — migrations, seed, upgrade rehearsal, format, lint,
  typecheck, unit, integration, production build, boot smoke — is
  green on the delivered tree.
