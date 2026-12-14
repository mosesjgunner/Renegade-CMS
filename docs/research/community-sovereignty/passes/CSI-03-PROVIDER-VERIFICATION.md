# CSI-03 — Provider Capability Verification + Honest Assisted Sharing

**Program:** CSI — Community Sovereignty & Universal Distribution (CSI-00)
**Deliverable:** CSI-00 charter §9 pass CSI-03; acceptance CSI-00 §10 A02, A03, A08, A09
**Scope of this document:** The complete execution record for the CSI-03 pass, written to match
what was built. CSI-03 makes connection health earned (provider-verified), fixes the social
network enum drift, makes manual-handoff completions unrepresentable as API deliveries, closes
the Mastodon reconciliation gap, and — per the owner's same-day scope update — promotes
verified connections on the coded networks to live delivery with handoff as the strict
fallback.

## Baseline record

| Field           | Value                                                                                                                                                                                                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repository      | https://github.com/mosesjgunner/Renegade-CMS                                                                                                                                                                                                                                                |
| Base commit     | `b3c62353` — CSI-02 (branch `csi-02-announcements`) on CSI-01 `0b907e84` on `d793c70a` (refs/gh/main at lane start)                                                                                                                                                                         |
| Branch          | `csi-03-provider-verification` (local only; pushes/merges are the owner's)                                                                                                                                                                                                                  |
| Founding docs   | CSI-00 charter (adopted by the owner 2026-12-14, "Start building"); CSI-00 baseline audit `00-BASELINE-AND-GAP-AUDIT.md` (provider classifications, unverified-health finding)                                                                                                              |
| Scope update    | Owner, 2026-12-14 15:16 CT, "Well fix it" — directed at the manual-handoff routing: verified connections on the coded networks (Facebook, Instagram, Threads, LinkedIn, X, TikTok) are attempted live; handoff becomes the strict fallback. Recorded in `01-PROVIDER-CAPABILITY-RECORD.md`. |
| Dependency gate | CSI-02 complete and committed locally (`b3c62353`). CSI-03 changes no CSI-01/02 contract; the announcement path consumes the same executor whose resolver this pass corrects.                                                                                                               |

## What was built

### 1. Enum fix (deliverable 1)

Migration `20261214_160000_csi03_provider_verification` adds `mastodon`, `pinterest`,
`telegram`, `discord` to **both** `enum_social_accounts_network` and
`enum_social_network_variants_network` (the CSI-01 lane's finding: both enums carried the
identical 10-value gap against the collection's 14), adds `unverified` to
`enum_social_accounts_credential_health`, and creates `external_posts.delivery_method`
(`provider-api` | `manual-handoff`, NOT NULL, default `provider-api`). Enum additions are
irreversible in Postgres; the migration's `down` drops only the column/type and says so.
Proven on a fresh-DB full migration chain (`test:migrations:fresh`, chain run twice) and by
the integration test that persists an account for all 14 networks plus variants for the
four previously dropped ones.

### 2. Credential verification (deliverable 2 — A02)

New module `src/modules/social/credential-verification.ts`:
`verifySocialCredentials(network, credentials)` returns
`verified | rejected | unverifiable | not-configured` with the route and a sanitized reason;
it never throws and never echoes credential material. All HTTP goes through the guarded
`socialFetch` dispatch boundary. Routes per network are tabulated in the capability record;
the shape cases are handled (TikTok's error-inside-200, Telegram's token-in-path, YouTube's
refresh-grant + channel check, Instagram's stored-ID vs `/me`). ActivityPub has no route —
its connections record `unverified` with the reason stated plainly.

The accounts route (`test` and `connect` actions) now verifies for **every** network before
health is written. Previously only Bluesky was checked — by borrowing the adapter _class's_
`createSession` — and every other credential, plus resolved references, was marked `healthy`
unverified; `test` defaulted to healthy. Now: `lastVerifiedAt` is written only on `verified`;
health maps verified→`healthy`, rejected→`revoked`, unverifiable→`unverified`,
not-configured→`not-configured`. The `unverified` health cannot dispatch (the executor's
`canConnect` accepts only `healthy`/`expiring`).

**Which Bluesky production uses:** dispatch and reconcile run through the **inline adapter
in `provider-runtime.ts`**; the `adapters/bluesky.ts` class is not the resolved provider.
CSI-03 verification mirrors the runtime transport (same endpoint, same credential fields).

### 3. Assisted-sharing honesty (deliverable 3 — A03)

The audit of the handoff path found one place a manual completion could be recorded as a
provider receipt: `completeManualHandoff` wrote the `external-posts` row with no provenance
and its doc comment called the row the item's "receipt". Now:

- the handoff completion writes `deliveryMethod: 'manual-handoff'` on the external-posts
  row and stamps the queue item `deliveryMethod: 'manual-handoff'` +
  `verification: 'operator-reported'`;
- the executor's publish settle writes `deliveryMethod: 'provider-api'` explicitly;
- no publish-attempt row is created for a handoff completion (unchanged, now asserted);
- the two existing `external-posts` creation sites are the only ones in `src/` (grep-proven)
  and both are stamped.

### 4. Reconciliation completion (deliverable 4 — A08)

Mastodon publish sent an `Idempotency-Key` but the adapter had no `reconcile`, so a
timeout-after-send could not settle from provider truth. `adapters/mastodon.ts` gains a
read-only reconcile in the YouTube pattern: the recorded provider ID is fetched and its
content compared exactly; otherwise the account's own recent statuses are corroborated —
exactly one exact-content match inside the schedule window settles, zero or two stay
quarantined `unknown`. GETs only. Verified per network: Bluesky (deterministic rkey +
getRecord), YouTube (recorded ID / recent-upload match), Mastodon (new) settle from truth;
the executor already refused blind resend for `remoteOutcome: 'unknown'` on every network,
and Discord/Telegram/Pinterest (no adapter reconcile) quarantine with resend disabled.

### 5. Resolver promotion (owner scope update — A02/A09)

`socialProviderFor(network, connection?)` now takes connection evidence. A network the
roster declares manual-handoff promotes to its coded adapter only when the evidence shows
verified health (`healthy`/`expiring`) **and** resolvable credentials. The executor passes
the account's stored health and the credential-resolution result; the accounts route passes
the same evidence to capability truth, so a verified connection displays as `available`,
not `manual-handoff`. Networks declared `unavailable` (ActivityPub) never promote; the
`manual` destination has no publish path; YouTube stays behind its installation gate.

Degradation: when a promoted connection's provider rejects the credential at send time
(`authentication`/`reconnect-required`), the settle parks the item as manual handoff with
the prepared copy, corrects the account's `credentialHealth` to `revoked` in the same
transaction, keeps the failed attempt on record, and creates no receipt. To make that
trigger reliable, the X, Facebook (album path), Instagram and Threads adapters now map
HTTP 401/403 to `reconnect-required` (Facebook's feed path and LinkedIn already did).
Content rejections (`validation`) and transient failures keep the ordinary paths.
TikTok's publish-init throws unstructured errors, so its send-time auth failure blocks
honestly through the generic path instead of degrading — recorded in the capability
record as a named follow-up, not hidden.

### 6. Provider capability record (deliverable 5 — A09)

`docs/research/community-sovereignty/01-PROVIDER-CAPABILITY-RECORD.md`: per-network
transport class, verification route, reconcile support, handoff behavior, each claim cited
to code opened in this pass or official documentation fetched 2026-12-14 (Mastodon,
Telegram, Discord, Bluesky lexicon). It distinguishes documentation support from
credential-backed verification, claims **nothing** live-verified, states the resolver rule,
and lists per network exactly what owner-supplied account/approval flips it live (Meta app
review; TikTok Direct Post audit; X developer access; LinkedIn posting product approval).

## Tests

- Unit `csi03-credential-verification.test.ts` — 50/50: per-network verified / rejected /
  unverifiable (throw + 500) / not-configured with a stubbed dispatch boundary, plus the
  provider-specific shapes and the health mapping.
- Unit `csi03-mastodon-reconcile.test.ts` — 9/9 (A08): recorded-ID settle, content mismatch,
  404, corroboration (one match settles; two matches, stale match, and no match stay
  unknown), no-credential and unreachable cases; GETs only.
- Unit `csi03-resolver-promotion.test.ts` — 33/33: promotion matrix for all six networks
  (no evidence / unverified / unresolvable → handoff; verified + resolvable → the coded
  adapter), Bluesky/Mastodon/ActivityPub/YouTube invariants, capability-truth parity, and
  stubbed-fetch live deliveries for X and Facebook (real adapter attempt + receipt shape)
  with 401/403 surfacing as `reconnect-required`.
- Integration `csi03-provider-verification.integration.test.ts` — 7/7 on a disposable
  `*_release_acceptance` DB: all-14-network account persistence + the four variant
  persistences + `unverified` health persistence; A03 handoff completion provenance
  (row + stamp + zero attempts + zero provider-api rows); a fixture-backed Bluesky delivery
  recorded `provider-api`; a verified X connection attempted live and receipted
  `provider-api`; an unverified X connection parking with zero provider calls; a 401 at
  send time degrading to handoff with the attempt on record, no receipt, the account
  revoked, and the follow-up item parking without a second provider call.
- Neighbors re-run green: CSI-01 (5/5), CSI-02 (4/4), RC3-16 journey (6/6), SOC-SEC-1
  (11/11), connect-tenant (3/3), bounded-reconcile (3/3). The two route suites gained a
  verification-module double (their contracts are hygiene/tenancy, not provider
  reachability); verification behavior itself is covered by the CSI-03 suites.
- Full unit suite: 4848/4848. Fresh migration chain: passed (twice-run).
  Format/lint/typecheck: clean.
- Privileged-call ratchet: one hand-justified change — `tasks.ts` overrideAccess 37→38
  (the degradation settle's in-transaction account-health correction), justification
  extended in place; baseline regenerated for nothing else.
- PERF-02 boundary ratchet: one baseline **shrink** — the accounts route no longer imports
  `adapters/bluesky.ts` (the borrowed class check is gone), so that internal edge was
  removed from `docs/v1/perf/boundary-baseline.json` by hand (4 lines); the ratchet's own
  guidance sanctions shrinking in the same change, and no other edge moved.

## Non-goals honored

No OAuth app creation or app-review submissions; no new provider adapters; no engagement
inbox (CSI-08); no Renegade ID/federation/pricing work. Nothing is claimed live-verified:
no real credentials exist in this environment, and the approvals that make verification
passable for Meta/TikTok/X/LinkedIn remain the owner's legs, itemized in the capability
record.

## Audit contradictions found

- The baseline audit described the six networks' adapters as "fully coded but routed to
  manual handoff" — accurate for the resolver, with one refinement: Instagram and TikTok
  publishing are media-first (they refuse text-only items in-adapter), so "live" for them
  means live for media items; the record states this per network.
- The audit's "credentials accepted healthy UNVERIFIED" applied to every non-Bluesky
  network; the route also silently trusted _resolved references_ of any network. Both
  paths now verify or land in an honest non-healthy state.
