# V1-HARD-01 — Identity, authorization and tenant boundaries — RESULT

## Verdict

**P0: 0. P1: 0.** No live critical/high issue was found; the
stop-and-report rule was not triggered. The lane's one routed defect,
**HF-05 (P2), is FIXED with cross-process proof**: member recovery codes
now burn through a database compare-and-set, closing the cross-process
double-mint window RC4-16 found. The outstanding HARD-00 sweeps for
HC-03 / HC-04 / HC-05 were executed against a two-site,
overlapping-slug fixture across five principals: tenant isolation and
denial equivalence **hold on every surface exercised**, with positive
controls proving the fixtures were real. One gap was **reproduced, not
fixed — because it is an owner decision, not a defect**: a member of
site A can write into site B's forum while posting-standing enforcement
is OFF (HF-18, owner decision #4; the flip-detector test ships as a
documented skip that must pass unmodified once the owner rules the
flip).

Candidate: branch `v1-hard-01-identity-boundaries` on main `355710b`
(includes the dots' UX-14 merges #214–#217).

## What changed

- `src/modules/identity/member-identity.ts` — HF-05 fix. New exported
  `claimMemberRecoveryCode(store, recordId, now)`: when the store
  exposes a database pool it runs
  `UPDATE member_recovery_codes SET used_at=$2 WHERE id=$1 AND used_at IS NULL RETURNING id`
  and the claim IS the burn (exactly one caller across every web
  process wins). Without a pool it returns `undefined` and consumption
  falls back to the pre-existing in-process locked path, which re-reads
  the record inside the lock before burning. The pattern mirrors
  `consumeIdentityToken` in the same file. All observable semantics
  preserved: malformed/unknown/used codes return plain `null`
  (indistinguishable to the caller); a code for a missing or
  non-active member is never burned (validation precedes the claim on
  both paths); success burns before minting, mints a
  `createdFrom: 'recovery'` session, revokes the member's other
  sessions, and audits `member.recovery_code.used`. No schema change,
  no migration.
- `tests/unit/member-identity.test.ts` — +3 tests (pool-fake CAS race →
  exactly one session; no-pool fallback single-use + replay refused;
  suspended member → `null`, code unburned, no session).
- `tests/integration/hard01-recovery-code-cas.integration.test.ts`
  (new) — two independent Payload instances (distinct `key`s, separate
  pools) race one code against the real database: exactly one session;
  a direct claim race yields exactly one `true`.
- `tests/integration/hard01-tenant-boundaries.integration.test.ts`
  (new) — the HC-03/04/05 sweep below (15 cases: 13 run, 2 documented
  skips).

## HF-05 — verification trail

Re-verified against code at `355710b` before fixing:
`consumeMemberRecoveryCode` serialized find→burn→mint with
`withKeyLock`, an in-process `Map` only. Two neighboring flows were
checked and are NOT affected: identity tokens already consume via the
pool CAS (`consumeIdentityToken`), and staff recovery codes already
consume atomically (`installation.ts`: `UPDATE recovery_codes … WHERE
user_id=$1 AND code_hash=$2 AND used_at IS NULL`). The member path was
the sole remainder. HC-02's PARTIAL status rested on exactly this; it
is now closed (see control matrix).

Accepted residual (informational, not a regression): on the pool path
the member-active check precedes the claim, so a suspension landing in
the validation→claim microsecond window does not stop the winning
claim's session — the same race shape `consumeIdentityToken`'s callers
already accept; cross-process there was previously no synchronization
at all. The member's next request re-evaluates
`memberMayAuthenticate`, so the window cannot extend a session's useful
life beyond that request.

## The sweep (HC-03 / HC-04 / HC-05)

Fixture: two sites, a published article under the SAME slug on both
(plus a site-B draft), forums on both. Principals: unauthenticated;
member of site A only; staff of site A (contributor grant on A only);
global owner (the installer's real shape — a `users` record with
`isGlobalOwner: true`); revoked identities (revoked member session,
suspended member, revoked staff admin session). Results, all against
the real DB and real route handlers:

- **Payload access layer (content):** anonymous read refused by id
  (403/404) and the anonymous list query refused outright (Forbidden —
  `tenantReadAccess` is staff-only by design; public rendering does
  not flow through this surface). Staff A reads site A; site B
  published AND draft return `NotFound`/404 by id; the slug query
  returns only site A's document. Staff A cross-site update/create
  denied, with persisted state verified unchanged. Global owner reads
  both sites including the draft (positive control).
- **Denial equivalence (HC-04):** staff A's error for the
  existing-but-forbidden site-B id is identical in name and status to a
  nonexistent id, on both the read and update paths.
- **Preview route** (`POST /api/admin/content/preview`): staff A on
  site-B content receives exactly the nonexistent-object response
  (404, `{error: 'Content preview is unavailable.'}`) and zero
  preview-tokens are minted by the attempt; staff A on site A and the
  owner on site B succeed (200, positive controls); unauthenticated,
  member-cookie and revoked-staff callers are refused (403).
- **Workflow queues route** (`GET /api/admin/workflow/queues?siteId=`):
  staff A asking for site B gets a 403 body identical to a nonexistent
  site id (the grant check runs before any site lookup); staff A on
  site A and the owner on site B pass.
- **Member principal:** the site-A member writes on site A (positive
  control). The site-B write case is the HF-18 flip detector (skip,
  below).
- **Revoked identities:** a revoked member session and a
  post-issuance-suspended member both resolve to the signed-out 401
  body verbatim on `GET /api/member-auth/sessions`, and the revoked
  token resolves to an `anonymous` community actor. A revoked staff
  admin session (`admin_sessions.revoked_at`) is refused by the
  preview route.
- **Module gating (HC-05):** at the registry level,
  `gatePayloadRegistrations` — the exact function `payload.config.ts`
  composes at boot — with the `forms` module disabled removes all
  forms collections/tasks and restores them when enabled; floor
  collections survive either way. The route-level leg remains NOT RUN
  (below).

Code-level confirmations recorded during the lane (no change needed):
`currentMember` re-evaluates `memberMayAuthenticate` and session
revocation/expiry on every call; the RC2 in-flight grant dedup
(`resolveOperatorGrantContext`: per-request WeakMap, evict-on-settle)
still resolves sequential calls fresh, so a mid-request grant change
is reflected on re-evaluation; a grant-linked owner with no grants is
deliberately NOT global (only the installer-shaped `isGlobalOwner`
record is), and a bare `role: 'owner'` record without the flag gets no
implicit authority once linked to a member.

## Findings register

| ID    | Sev | Owner                            | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----- | --- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HF-05 | P2  | HARD-01                          | **FIXED in this lane** — member recovery-code consumption lacked a DB compare-and-set (cross-process double-mint). Fix + unit/integration proof above.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| HF-18 | P2  | Owner decision #4                | **Reproduced, owner-deferred** — a site-A-only member created a discussion in site B's forum (`createForumThread` resolved instead of rejecting; the thread persisted). Root cause is posture, not a code hole: posting-standing enforcement is OFF (`src/modules/community/site-standing.ts`, `enforcementEnabled: false`, "the preview never blocks a write") and the flip is owner decision #4 (standing enforcement), which lanes must not enact. Bounded: authenticated member, public forum write only; no private-data read, no staff authority. The sweep's cross-site case ships as a documented `it.skip` flip detector — unskip on the owner's ruling; it must then pass exactly as written. |
| HF-19 | P3  | HARD-14 (or HC-05's next runner) | HC-05's route-level leg is NOT RUN: `scripts/run-integration.mjs` pins `RENEGADE_MODULES=all`, so no disabled-module boot exists in this harness. Registry-level gating is proven (this lane) and UX-01 proved registry gating previously; what remains unproven is that a disabled module's routes 404 for member/staff principals in a real boot. Needs a second boot profile in the acceptance harness.                                                                                                                                                                                                                                                                                              |

## Gauntlet (final tree, run solo, serial)

- **Fresh migrations: PASS** — full chain on an empty
  `*_release_acceptance` database ("Fresh migration acceptance
  passed"). Run twice (a VM replacement wiped the first environment;
  re-provisioned and re-run green).
- **Fixture seed: PASS** (`db:seed`, `ALLOW_FIXTURE_SEED=true`).
- **Upgrade migrations: PASS** — rehearsal from the rc4-01 state
  (`20261126_120000_rc3_ce_monetization`) to current, **zero data
  loss**, at stock PostgreSQL defaults (`max_locks_per_transaction=64`
  verified by SHOW; never raised). Run twice (same replacement).
- **format:check: PASS** — repo-wide (`prettier --check .`), pinned
  Prettier 3.6.2, including every shipped file (`.ts`, docs).
- **lint: PASS** — `eslint . --max-warnings=0`, exit 0.
- **typecheck: PASS** — `node scripts/typecheck.mjs`, exit 0.
- **unit: PASS — 3,566 / 3,566 tests, 425 files** (baseline 3,563 +
  the 3 new HF-05 tests).
- **integration (lane files): PASS** — `hard01-recovery-code-cas`
  2/2; `hard01-tenant-boundaries` 13 passed + 2 documented skips
  (HF-18 flip detector; HC-05 route-level leg, HF-19).
- **integration (affected regression suites): PASS** —
  `ux03-member-recovery`, `rc321-identity-journey`,
  `rc415-identity-chain`: 17/17.
- **Production build / smoke / browser: NOT RUN locally** — VM ~6 GB;
  CI arbitrates after the owner's merge.

Environment note: the VM was replaced mid-lane (uptime reset). The
post-replacement replay restored PostgreSQL 16 and the (empty)
acceptance databases; migrations + seed + upgrade rehearsal were
re-run green afterward, and every leg reported above is from the
final tree. The `rc404-env.local` file's PG password is stale against
the current role password; the lane used `18b-mig.env` credentials
(verified live) plus a derived `*_upgrade_acceptance` URL.

## NOT RUN / limits

- Production build, smoke, browser journeys: NOT RUN locally (above).
- HC-05 route-level disabled-module leg: NOT RUN — HF-19.
- Preview-token redemption (`/preview/article/[token]`): NOT RUN — it
  is a React server component, not a route handler; the token-minting
  route (the authorization boundary) is exercised instead.
- Direct cross-site `payload.jobs.run`: NOT RUN — jobs execute
  system-side with `overrideAccess` by design (no principal); the
  staff-facing queue entry point is exercised instead.
- Member cross-site write assertion: NOT RUN as a live assertion —
  shipped as the HF-18 flip-detector skip (the behavior was
  reproduced once, in the pre-skip run, and is recorded under HF-18).
- Owner decisions: none enacted. Decision #4 (standing enforcement)
  is the named gate for HF-18's closure.
