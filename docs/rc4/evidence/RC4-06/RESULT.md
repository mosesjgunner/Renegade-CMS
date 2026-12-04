# RC4-06 — Creator Media — RESULT

Pass: RC4-06. Base: fresh GitHub main `43b9f1c` (PR #177 merge; the
full release gate was green at the base — 73 browser passed / 0 failed
/ 1 skipped, owner-reported from the GitHub run). Branch:
`rc4-06-creator-media`. One PR, owner's merge tap.

Scope: RC4 ledger rows 12–18 (media studio, DAM, graphics, podcast
studio, video/livestream, interviews, events). Launch state on fresh
main: #12/#13/#14/#16/#17/#18 E2, #15 E1 with blocked legs (Apple/
Spotify directory acceptance; owner listen-check). Per RC4 discipline,
RC3 exit levels do not change in a pass; all seven rows move to
IN PROGRESS with evidence = this RESULT. The E3 claim itself is the
RC4-16 exit audit's to make.

The pass opened with a full audit of the family (no Harbor gauntlet
had verified it end-to-end): three read-only audits covering the
podcaster branch, #12–#14, and #15–#18. The build list below is what
the audits found missing — code first, proof where only proof was
missing.

## The podcaster recovery — verdict: review complete, zero cherry-picks

The `podcaster-product` branch (27 commits, POD-00..POD-23, tip
`f8ef71c`) was reviewed line by line against current main, as the
charter requires (review/cherry-pick, never blind-merge). Findings,
verified by the lead on the final tree:

- **Zero files exist on the branch that main lacks** (`ls-tree`
  comparison: 0). Every branch path — studio routes/UI, POD
  migrations, docs, pod\* tests — is on main, usually in evolved form.
- Every branch-side insertion in the delta files is a superseded
  variant or a divergent regression. Main's guests service wraps
  lobby mutations in a transaction + advisory lock the branch lacks;
  main's caption codec is strictly stronger than the branch's inline
  copy; main's render pipeline adds denoise/de-click/per-speaker
  leveling the branch predates.
- Porting branch hunks would have **reintroduced closed defects**:
  the branch's upload-sessions resolver falls back to "the first
  member in the DB" as session owner (main removed it), its feed
  builder restores the members-only sidecar leak POD-RC-01 closed,
  and its validator restores the false-green for URL-less enclosures.
  None of it was ported. (Defect details stay in the internal audit;
  per standing practice nothing is published ahead of a fix — here
  there is nothing to fix, main is already correct.)
- The one branch-only feature block (a YouTube adapter in
  media/publishing.ts) is dead code on its own branch with an
  auth model main replaced with owned-OAuth.

**The podcaster build already lives on main in evolved form.**
POD-RC-01's HOLD was never about missing code: it is the directory
acceptance legs and the owner's listen-check, which remain blocked
below.

## What was built

### #14 Graphics Studio — a real surface (was: proven backend, stub UI)

- `assertGraphicDocument` hardened before any client-supplied layers
  were accepted: bounded layer/edit counts, per-edit-type validation
  (unknown types denied), finite bounded coordinates, text limits,
  NaN opacity rejected.
- New service (`graphics/documents.ts`): site-scoped readback for
  reopening, layer editing with the same rights re-checks as create,
  source-revision rebinding, history entries, derivative recipe sync.
  `edit-sessions` — previously dead schema — is wired (active on
  open, committed on save).
- API routes under `/api/graphics/` (create, read, update layers,
  render, approve) behind the `media-studio` module gate: 404 when
  the module is off, actor/scope derived from the session.
- The `/graphics-studio` page is now a working surface (the
  "saving are unavailable" stub is gone): create → edit layers →
  save → reopen → render → approve → export with the output's
  dimensions and checksum shown. Deciding journey proven at
  integration level against real PostgreSQL + Sharp (output PNG
  verified 1200×630 with checksum + download URL; malformed layers
  denied with the stored document untouched; rights-denied sources
  refused at create and at save; cross-site readback refused). A
  browser spec (`med-ext-02-graphics-studio`) covers the UI journey;
  it is CI-arbitrated (see Limits).

### #13 DAM — folders, signed private URLs, real search

- **Folder hierarchy** over albums: `albums.parent` (one additive
  migration), a folders service with same-site enforcement,
  cycle-safe moves, and a delete guard that refuses non-empty
  folders (media is never cascade-deleted). A tenant-boundary hook
  fix was required so album parents resolve against albums, not
  categories.
- **Signed, expiring private-delivery URLs**: stateless HMAC tokens
  (default 1 h, hard cap 7 days), minted only by staff who pass the
  delivery route's operator bar. At delivery the token substitutes
  only for the published-backing/session requirement — signature,
  expiry, and live state/rights checks (tombstone, quarantine,
  rights expiry/embargo) are all re-evaluated per request. Invalid
  or expired tokens fall through to the normal denial with no
  oracle.
- **Library search is database-backed**: `listScopedMediaLibrary`
  pushes q/kind/mime/retention into Payload `where` clauses and
  pages through all matches (visible bound 5000) instead of
  filtering one in-memory page of 200. The usage filter still runs
  in memory — it depends on the usages join — but now over the full
  filtered set. Proof includes a >200-asset library.
- **Open-media library (feedstock)**: Openverse + Wikimedia Commons
  search/import, server-side, no account, no user tracking.
  Licences are mapped before any bytes move (CC0/public-domain →
  `public-domain`; CC BY family → `creative-commons`; anything else
  refused), attribution is persisted (creator credit, source URL,
  licence), and imports run through the same upload funnel and
  magic-byte inspection as uploads — spoofed bytes are denied.
  MediaPicker gains an Open library tab. **GIF decision**: Giphy/
  Tenor-class libraries require API keys and phone home; a GIF
  reach-for that surveils the user fails the brand test and stays
  out. Openly-licensed GIFs remain reachable through Commons
  (results are image-filtered, GIFs included).

### #15 Podcast Studio — two privacy fixes; clip-cutting proven

- **Members-only leak closed**: publishing a members-only episode
  (episode flag or members-only show) now requires its audio asset
  to be non-public (`publicPolicy: 'private'`); the guard reuses
  `publicMediaPolicyAllows` verbatim and is wired into publish,
  audio replacement on published episodes, and episode restore (a
  second unguarded publish path the audit caught). Proof uses
  distinct assets per episode (the old suite shared one public
  asset, which is why this was invisible), plus a downstream
  fixture (pod18) that had encoded the unsafe pairing — corrected.
- **Member feeds are host-bound**: member-feed and enclosure routes
  resolve the show through the same canonical-host binding as the
  public feed (fail-closed on unknown/ambiguous hosts), proven with
  two real sites sharing one show slug.
- **Local clip-cutting (feedstock) proven end-to-end**: the render
  pipeline's clip profile cuts a 15 s window from a 120 s episode
  file, fully local; the output's duration is verified with ffprobe.
  Transcription stays local by default (command provider; loud
  failure when unconfigured); the only egress is the opt-in BYO
  HTTP provider, off by default. Nothing about AutoClip's cloud
  shape was copied.

### #16 Video & livestreaming — entitled playback exists now

- Non-public VOD previously had **no** authorized playback route
  (denial by absence — entitled members couldn't play either). The
  video route now accepts the DAM's signed private links, verified
  against the video's source media asset: anonymous → 404, valid
  token → 206 range streaming, expired/tampered → 404. Rights and
  state checks still run inside verification.
- The Cloudflare live provider remains restricted to unrestricted
  public theaters by construction (`managedRoom`); MediaMTX gateway
  authorization (short-lived HMAC credentials bound to an access
  version) was already strong and is unchanged.

### #17 Interviews — consent is now a gate, and attribution works

- One additive field (`interviews.guestConsent`, one migration)
  records capture-time consent attestations. Capture refuses guests
  without consent on file; a new publish gate refuses unconsented
  interviews; export re-checks the stored record, so even an
  interview marked published by a raw write cannot be exported
  without consent. Existing rows read as "no consent on file" —
  fail-closed.
- **Attribution fix**: export resolved guest names from fields the
  authors collection doesn't have, so exports carried raw UUIDs.
  It now resolves `displayName`; the journey test asserts the
  guest's name appears and the UUID does not.
- The invite/consent/record leg itself lives in the podcast guest
  system and is proven there (pod10). Residual, recorded for the
  owner: the guest system's `guestConsentPolicy` still defaults to
  `warn` (admit + flag) rather than `block`; the gate exists and is
  proven when set. The interview path built here does not depend on
  that default.

### #18 Events — RSVP, calendar presence, observability

- **RSVP exists**: `event_rsvps` (raw-SQL table in the RC4-05
  pattern; one migration). Member-only identity, entitlement checks
  mirroring event visibility (gated → 403, draft/private → 404),
  capacity with waitlist and promote-on-cancel. Seat accounting is
  serialized per event (row lock + idempotency key + partial unique
  index): 6 concurrent registrations for 1 seat produce exactly 1
  confirmed, 5 waitlisted, 0 errors. Operator list/count endpoints
  are permission-checked. Route: `/api/events/[id]/rsvp` (member
  session, CSRF, 404 when the events module is off).
- **Events are in the unified calendar**: a new `events` provider
  projects occurrences through the events module's own expansion
  with the public feed's privacy rule (entitlement-gated and
  private events never appear — the provider has no member
  context). No test anywhere asserted a provider count, so no
  expectation updates were needed (grep-verified).
- **Discovery observability**: when host→site resolution yields no
  site, public event discovery now logs `EVENTS_DISCOVERY_NO_SITE`
  with the host. Behaviour is unchanged (still fail-closed); the
  R4-era silent-empty failure mode is now diagnosable.
- **Feed reliability at scale**: 60 series (50 single + 10 weekly)
  produce exactly 90 occurrences and 90 ICS VEVENTs through the
  route's own expansion/serialization path. The R4 0-of-3 discovery
  defect was confirmed already fixed on main (series filtered
  before expansion, occurrences re-checked after); the browser
  spec's DST scenario stands.

### #12 Media Studio — proof top-ups

The studio was already at journey level (med-06's 14-stage
acceptance; resumable-upload recovery). This pass adds the missing
proof for `recoverStaleVideoJobs` (stale-claimed video jobs are
requeued with forced idempotency keys and reset to queued) and the
entitled-playback/private-link coverage above.

## Blocked legs (unchanged, owner-only)

- **Apple / Spotify directory acceptance** — accounts do not exist
  yet; the owner's to create. The feed machinery (Podcasting 2.0,
  validator with prerequisites vs directory acceptance split,
  directory owner email) is built and proven locally.
- **Podcaster listen-check** — the owner's ears; no agent can sign
  the listening leg.
- **Public/remote livestream interop** — unproven; the independent-
  client live proof (CRE-08) remains env-gated to a provisioned
  rig. PeerTube is a named federation **candidate** for video/
  livestream — reference only, no adoption decision, no integration
  built.

## Honest limits

- The graphics browser journey (`med-ext-02`) is proven locally at
  integration level; its browser run is CI-arbitrated — this VM
  OOMs on the production build the harness needs, and the
  dev-server spot check is latency-bound on this rig (see
  Gauntlet).
- Real ASR quality, real browser/mic/camera capture, real WebRTC
  NAT/TURN traversal, and a real Icecast audience remain
  environment legs: the machinery is proven against local providers
  and labelled fixtures, not against the open internet.
- The `livestreams` collection remains a thin shell; the working
  live surface is theater sessions (live-media), unchanged here.
- Library search's usage filter is in-memory by necessity (join
  semantics), now over the complete filtered set; the 5000-asset
  bound is explicit in code.

## Gauntlet (lead verification, final tree, CI order)

- Fresh migrations: PASS (all migrations incl. the three RC4-06
  migrations apply cleanly). Re-verified after a mid-run VM
  replacement wiped the first attempt's environment.
- Seed: PASS.
- Upgrade migrations: PASS (rc4-01 → current rehearsal, zero data
  loss).
- format:check (repo-wide, incl. harness .mjs): PASS.
- Lint: PASS (0 warnings).
- Typecheck: PASS, after two lead fixes on the final tree: (1) the
  committed `payload-types.ts` was restored and the pass's two
  additive fields hand-applied in the committed style (+12 lines) —
  a full local regeneration drifts ~750 lines on this box (its
  generator expands JSON unions the committed file keeps compact)
  and broke an unrelated module's types; (2) a null-narrowing fix
  in the video-media route.
- Unit: PASS — 388 files / 3,295 tests (base 385 / 3,269; the delta
  is this pass's new unit suites).
- Integration: PASS — 152 files passed / 5 skipped, 865 tests
  passed / 14 skipped (skips are the pre-existing env-gated files).
  The first integration attempt was invalidated by a VM replacement
  mid-run and re-run from scratch; its partial numbers are not
  used anywhere in this evidence.
- Production build: NOT PROVEN LOCALLY — two solo attempts were
  OOM-killed at "Creating an optimized production build" on this
  ~6 GB-capped VM (the established local ceiling for this repo;
  the build log shows no code error). CI is the build arbiter, as
  in RC4-05. Smoke therefore also stands CI-arbitrated.
- Browser gate: the full gate needs the production artifact, so it
  is CI-arbitrated. As a spot check, the media family's browser
  specs were run against the dev server on this rig: med-06
  (command center) PASSED; events-workflow completed every journey
  step except its final cross-tenant check, cut off by the spec's
  own 30 s test budget under dev-server latency; med-01, med-03
  and med-ext-01 (pre-existing specs, green in CI at the base)
  timed out waiting on upload completion under dev latency — the
  upload path is untouched by this pass; med-ext-02 (new) passed
  its create/edit/save/reopen steps in successive runs but the
  render step exceeded the spec's 30 s visibility timeout under
  dev-server route-compile latency (a diagnostic run with a
  longer budget failed at a different, earlier cold route,
  confirming latency rather than a product defect; the identical
  journey is proven end-to-end at integration level against real
  PostgreSQL + Sharp). Dev-mode results are reported as exactly
  that; the production gate in CI is the arbiter for all six.
- Ledger check (`check:rc4-ledger`): PASS; rows 12–18 IN PROGRESS
  (7 lines changed per ledger file; row 15 keeps its blocked-leg
  text).
