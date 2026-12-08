# V1-UX-03 — Identity, access, roles and recovery experience — RESULT

## Verdict

**P0: 0. P1: 1 — FIXED (UXF-051: member recovery codes could not be
used anywhere).** Seventeen new findings (UXF-043–049 staff side,
UXF-050–060 member side): **13 FIXED in this lane, 4 FILED** (UXF-047
session-expiry redirect context → UX-06; UXF-048 invitation-summary
browser-proof fixture gap; UXF-049 stale rc02 spec; UXF-055 studio gate
→ UX-14). The two findings UX-01 filed to this lane are closed:
UXF-041 as UXF-043, UXF-042 as UXF-050. **No privacy leakage**: every
denial surface tested returns responses indistinguishable from the
nonexistent-resource case. **No server-side identity/authorization
logic was redesigned** — the only API change is error-response mapping
in the member session-revoke route (UXF-060). Human usability testing
and screen-reader legs are **NOT RUN** (no participants); browser/OS
passkey prompts on real hardware are **NOT RUN**. No screenshots were
taken in this lane.

## The P1 — recovery codes had no door (UXF-051)

Member settings issued recovery codes with "sign you in if you lose
your passkey" copy, but no UI anywhere called
`POST /api/member-auth/recovery-codes/use`. A member who lost their
passkey device held a code with no way to use it — the lane's
definition of a P1 (core recovery task impossible). Fixed: a
recovery-code sign-in form on `/member-auth` against the existing
endpoint. Proven by integration (code sign-in returns 200 and sets the
`renegade-member` session cookie; member flows never set the staff
`renegade-passkey` cookie) and by the browser keyboard-only recovery
path.

## What was fixed, by surface

### Staff / operator

- **Guided-setup gate split (UXF-043, closes UXF-041).** Signed-out
  (401) and signed-in-no-access (403) were conflated into one gate
  whose "sign in" advice was wrong for signed-in users. Now 401 shows
  a sign-in gate mirroring the operator pages' redirect (with
  "session has expired" wording where applicable) and 403 names the
  real fix: ask the owner for access.
- **Login honesty (UXF-044).** Pre-flight passkey-support check with a
  plain next action; any passkey error surfaces the honest rule —
  recovery code, else an owner/administrator must re-invite; "no other
  way back in" — with a one-click switch to recovery mode, which
  states the same rule up front. Recovery label corrected ("Owner
  Email" → "Owner / Staff Email": staff receive codes at enrollment);
  dev copy removed.
- **Enrollment honesty (UXF-045).** Before the register button: the
  two facts that matter — there is no password and no "forgot
  passkey" reset (lost passkey + lost codes = a new invitation is
  required), and the invitation covers one site only (Site access
  row). Browser-support guidance up front; role no longer raw
  uppercase; registration errors carry next actions.
- **Privilege changes show scope before, result after (UXF-046).**
  Staff invitation is now two-step: "Review invitation" shows the
  invitee email, a human role label, the site name, what the role can
  do, and the one-site-only scope ("does not grant access to any
  other site") before Confirm/Cancel. After create and after revoke,
  an authoritative `role="status"` result is shown (revoke previously
  vanished the link silently).

### Member

- **Orders gate (UXF-050, closes UXF-042).** The page is a full state
  machine (loading / signed-out / load-failed / loaded). Signed-out
  renders a sign-in prompt card linking `/member-auth` — never the
  fake "No orders yet." list; load failure offers retry.
- **Magic-link states speak (UXF-052, UXF-057).** `/member-auth` now
  honors the `?error=invalid-token` and `?status=pending-approval`
  redirects with explanations and next actions; the verify page
  offers "Request a new sign-in link" on failure and reserves the
  settings CTA for success. Single-use + 15-minute expiry are stated
  at request time, on the page and in the email body itself.
- **Sessions are visible and endable (UXF-053).** Settings gains a
  "Sign-in sessions" section over the existing API: plain-language
  origin (Email sign-in link / Passkey / Recovery code / Connected
  account), last active, expiry, per-session sign-out, and
  sign-out-everywhere with its consequence stated. A loading state
  replaces the pre-load false "No active sessions found.".
- **Session expiry mid-task preserves work (UXF-054).** A settings
  save that hits 401 now stashes the edits (sessionStorage), shows an
  explicit "your session expired" alert with "Sign in again", and
  restores the edits with a notice after re-authentication — proven
  end to end in the browser (sessions revoked server-side mid-edit →
  save → re-auth → edited display name restored).
- **Recovery truth (UXF-058).** Verified from code: member recovery
  codes are single-use, never expire (no expiry field — valid until
  used or replaced), and using one revokes the member's other
  sessions. All three facts are stated at issue (settings) and at use
  (member-auth form); both surfaces state that a lost passkey cannot
  always be recovered.
- **Small truths (UXF-056, UXF-059).** Profile revision history no
  longer renders raw audit codes (`member.profile.updated` → plain
  language). After successful deactivation, settings navigates to
  `/member-auth` instead of staying rendered as if signed in.

## Auth-state coverage matrix

| State | What the user sees | Next action | Evidence |
| --- | --- | --- | --- |
| Invitation expired | "Invitation Expired" | Ask owner for a new invitation; Go to Sign In | Integration (TOKEN_EXPIRED) + browser |
| Invitation used / revoked | "Invitation Already Used" | Sign in normally | Integration (TOKEN_ALREADY_USED) + browser |
| Invitation invalid / missing | "Invalid Invitation" | Go to Sign In | Integration (INVALID_TOKEN) + browser |
| Invitation wrong site | Generic invalid (message names neither site) | — | Integration asserts neither site id appears |
| Staff lost passkey | Error + the honest rule on /login | Recovery code (one-click switch) or re-invitation | Browser (recovery-mode text) |
| No WebAuthn support (staff) | Plain unsupported message; pre-registration warning on /enroll | Current browser/device, or recovery code | Code + browser-visible enroll warning; forced-unsupported leg NOT RUN |
| Staff invite denial | Identical 403 body for hidden-existing and nonexistent site | — | Unit: bodies deep-equal, site name absent, create not called |
| Signed-out on staff surface | Operator pages redirect; guided-setup shows the matching sign-in gate | Sign in | Browser |
| Signed-in, no site access | Guided-setup 403 gate | Ask owner to grant access | API 403 contract; browser leg NOT RUN (no fixture) |
| Session expiry mid-task (staff) | Silent redirect to /login | Sign in again | FILED as UXF-047 |
| Privilege grant / revoke | Pre-confirm summary with site scope; authoritative result after | Confirm / Cancel; link shown after create | Code + route unit tests; browser leg skipped (UXF-048) |
| Signed-out, member orders | Sign-in prompt card | "Sign in or create account" | Browser |
| Signed-out, member settings | Sign-in gate with link (verified intact) | Sign in | Browser |
| Magic link invalid / expired / used | State named on verify / member-auth | "Request a new sign-in link" | Browser + integration (expired link) |
| Registration pending approval | Explanation on verify and member-auth | Request a new link after approval | Browser (redirect copy) |
| Recovery code valid | Signed in; other sessions revoked (stated) | Lands in settings | Integration |
| Recovery code invalid / used / replaced | One non-oracle error + guidance naming all causes | Retry, or email sign-in link | Integration (unknown ≡ used) + browser keyboard path |
| No WebAuthn support (member) | "Passkeys are not supported by this browser" | Email link / recovery code | Copy fix; ceremony NOT RUN in this lane's spec |
| Passkey cancelled / failed (member) | Message offers email link or recovery code | Choose either path | Browser-asserted copy |
| Session expiry mid-task (member settings) | "Your session expired… edits are kept safe" alert | "Sign in again" → edits restored with notice | Browser end-to-end |
| Session revoked elsewhere | Generic 401 on session surfaces | Re-authenticate | Integration |
| Foreign / nonexistent session revoke | Identical 404 "Session not found." | — | Integration deep-equal |
| Hidden member profile | `notFound()`, identical to a nonexistent handle | — | Code-verified |

## Negative / leakage results

- Staff invite denial: 403 bodies for a hidden existing site and a
  nonexistent site are **deep-equal**; the site name never appears;
  no invitation is created.
- Invitation wrong-site error names **neither** site.
- Recovery-code errors are a single non-oracle response: unknown code
  ≡ used code (identical status + body).
- Session revoke: foreign id ≡ nonexistent id (identical 404 body);
  the foreign session remains valid.
- Hidden member profiles 404 identically to nonexistent handles.
- Member flows never set the staff session cookie.

## Tests

- Unit: UX-03 staff denial suite 2/2 + existing staff-invite route
  3/3 (worker runs); full unit suite in the coordinator gauntlet
  below.
- Integration: `ux03-staff-enrollment-states` 5/5 (valid, expired,
  used, invalid, wrong-site-no-leak); `ux03-member-recovery` 9/9
  (recovery lifecycle, non-oracle errors, session-revoke equivalence,
  expired magic link).
- Browser: staff spec 4 passed / 1 skipped (the skip is UXF-048);
  member spec 3/3 — including virtual-authenticator enrollment
  completed keyboard-only (focus + Enter) and the session-expiry
  draft-restore journey.
- Gauntlet (coordinator, final tree): fresh migrations PASS · seed
  PASS · upgrade migrations PASS (rc4-01 → current, zero data loss) ·
  repo-wide format:check PASS · lint PASS · typecheck PASS · unit
  3,537/3,537 (416 files; baseline 3,534 + 3 new) · UX ledger checker
  PASS · integration full run 973 passed / 1 failed tests (1,011
  total; both UX-03 suites green inside it) with 3 suite-level
  failures, all proven pre-existing local-rig phenomena, none a
  UX-03 regression: rc322 + rc415 hit the known cross-suite
  "localhost" origin collision (they pass standalone, 17/18 in the
  3-file standalone run), and upgrade-migration's child rehearsal
  takes 56s on this rig against the test's 60s spawn timeout — it
  passes standalone alone (1/1) and the rehearsal itself passes as
  a gauntlet step (exit 0, zero data loss). Production build/smoke
  NOT RUN locally (rig limit) — CI arbitrates. A third VM
  replacement landed during the coordinator's standalone runs;
  PostgreSQL was rebuilt and every affected leg re-run afterward.

## Filed, not fixed

- **UXF-047 (P3)** → UX-06: operator session-expiry redirects carry
  no "session expired" context; needs a redirect-reason contract.
- **UXF-048 (P3)**: invitation-summary browser proof blocked on a
  fixture gap (fixture operator is staff, not owner; dual-shell
  ambiguity on the Security view). The leg skips cleanly.
- **UXF-049 (P3)**: stale `tests/rc02/staff-invitation.spec.ts`
  expects pre-UX-03 labels; outside Playwright's testDir.
- **UXF-055 (P2)** → UX-14: the studio gate offers no sign-in link
  (same disease as UXF-042, outside this lane's edit territory).

## NOT RUN (named, never inferred)

Browser/OS passkey prompts on real hardware; human participants;
screen-reader legs; the forced-unsupported-browser leg; the
signed-in-no-access browser leg; the invitation-summary browser leg
(UXF-048); production build/smoke locally (CI arbitrates).

## Environment note

The VM was replaced twice during this lane, wiping PostgreSQL (then
its install). Both workers rebuilt it (role + databases re-created
from the env files, fresh migrations + seed re-run) and re-ran their
suites green afterward; all counts above are post-recovery.
