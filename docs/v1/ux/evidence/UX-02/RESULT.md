# V1-UX-02 — RESULT

## Tomorrow's session (Tue Dec 8 — your first sit-down, updated by this lane)

This section replaces the first-run part of UX-00's "Tomorrow's
session". The three things that bit on this path are fixed:

1. **Setup no longer cries wolf.** The "changed in another tab"
   warning (UXF-033) is gone in a single tab — and we know why it
   happened (see "UXF-033" below; it was the setup page arguing with
   itself, not another tab and not the server). Your answers now save
   at every step, provably: the regression test walks setup at full
   speed with slow saves and checks the server's copy at the end —
   every checkpoint is there. A **real** second tab changing the same
   setup still triggers the warning and still cannot overwrite you;
   that direction is tested too.
2. **There is a Publish button.** Open "Your first draft", and in the
   right-hand column, directly under **Status**, there is now a
   **Publish** button. Click it and the post is live — the screen
   says "Published — live now." It is the same machinery as Status →
   "published" → Save (no second publish path), so the two can never
   disagree: after publishing, the Status dropdown reads "published"
   too. If a published post is edited, the button comes back as
   **Publish changes**. Tomorrow's move is just: write, then Publish.
3. **No privacy banner in your way.** The visitor consent banner no
   longer appears on `/setup` or `/guided-setup` (UXF-036). Nothing
   is recorded or agreed on your behalf — the banner simply isn't
   shown on the two first-run screens. Your site's public visitors
   still get the banner exactly as before, and nothing tracks anyone
   without a real "yes" (analytics stays off until a visitor chooses).

**The path as you will walk it tomorrow:** `/setup` (five steps,
passkey at the end, save your recovery codes) → `/guided-setup`
(orient yourself, look at visibility, remove example content if you
want — it's a two-step review that names what goes and what's
protected) → open the starter draft → **Publish** → it's on your
public site.

**What still bites, honestly:**

- **Guided setup can sit on "Loading your sites…"** the first time
  on a cold server. It's loading, not broken (UX-00 made it show its
  heading while it loads).
- **Refunds still have no screen** (UXF-001, the program's one P1) —
  filed to UX-10/HARD-06, unchanged by this lane.
- Everything UX-00 listed as still open outside the first-run path is
  unchanged by this lane.

**Human usability testing remains NOT RUN** — no participants; every
claim above rests on automated journeys, unit tests, and code review,
not on watching a person do this.

---

## What UX-02 was

The first-run lane of V1-UX-01: installer, `/setup`, `/guided-setup`,
owner enrollment + passkey/recovery, starter content, first
draft/preview/publish. It took UX-00's first-run backlog as its input
and the owner's word ("Fire UX-02, and add the Publish button too")
pulled UXF-032 in from UX-07.

Base: UX-00 tip `9bb4c3d` (stacked; UX-00 not yet merged). Fresh
GitHub main at lane start: `2c8783f` (RC4-16, PR #196).

## UXF-033 — the false "changed in another tab" warning (P2) — FIXED

**Root cause (client-side; the server protocol was never at fault).**
The server draft protocol (`src/modules/operations/setup-draft.ts`)
is optimistic concurrency: a save must present the stored version; a
stale version earns a 409 `DRAFT_CONFLICT`. That design is pinned by
unit + integration tests and is correct. The setup form
(`src/app/(frontend)/setup/setup-form.tsx`) broke it three ways:

1. **Racing saves presented the same version.** `saveDraft()` was
   fire-and-forget on every step transition, and the client's version
   ref advanced only in the success-response handler. Two saves
   issued before the first response returned presented the **same**
   version — the server accepted one and correctly 409'd the other,
   and the user saw "changed in another tab" in a single tab.
2. **A late restore could rewind the version.** The restore-on-load
   GET raced the first save; its response could reset the ref to a
   pre-save snapshot, wedging every later save behind the banner.
3. **A 409 never resynced and never cleared.** The error state was
   only cleared by the final submit, so one transient conflict
   stranded every later checkpoint and the banner stuck.

Excluded by evidence: the readiness route writes nothing to the
draft; `setup_draft_version` is `NOT NULL DEFAULT 0`; the only writer
of the draft is `saveSetupDraft` itself.

**Characterization (before the fix).** `tests/browser/v1-ux02-setup-draft.spec.ts`,
dev-server vehicle, draft-save responses delayed 1.5 s to force the
overlap UX-00's machine-cadence walk hit by timing: the single-tab
test **failed for exactly the diagnosed reason** — the server draft
ended stuck at step 2 of 4, checkpoints 3 and 4 eaten by false 409s.
The two-tab protection test passed (the protection was never broken).

**Fix.** New client-safe module `src/modules/operations/setup-draft-client.ts`:
a saver that serializes restore + saves through one promise chain
(never two requests in flight; every save presents the saver's
current version at send time). On a 409 it resyncs once: if the
stored draft carries **this tab's** operationId, the winning write
was its own (e.g. a lost success response) — adopt the stored
version and retry silently. If the stored draft is gone, retry from
version 0. Only a stored draft owned by a **different** operationId
is a genuine conflict: the saver latches, shows the same warning,
and later saves return without touching the network — the cross-tab
protection is intact until reload. The form now keeps the warning in
its own state (draft saves no longer touch the shared submit-error
state). The server contract is unchanged.

**Proof.** Unit: `tests/unit/setup-draft-client.test.ts` drives the
saver against the **real** server planner — concurrent saves thread
versions 1→2→3 with max one request in flight; a lost response
self-heals with no conflict callback; a foreign operationId conflicts
exactly once, latches, and leaves the stored draft untouched; a late
restore never rewinds. Browser: on the fixed tree both spec tests
pass — single tab at full speed with slowed saves: no warning, all
four checkpoints persist (final draft: step 4, version 4); two tabs:
the stale tab still gets the 409, sees the warning, and the server
draft stays the winning tab's.

## UXF-036 — consent banner over the first-run screens (P3) — FIXED

`(frontend)/layout.tsx` mounts `ConsentManager` on every public-shell
page; with no recorded choice it rendered the fixed banner form over
`/setup` and `/guided-setup`. The manager now suppresses the
unrecorded-choice banner on exactly those two path prefixes (via
`usePathname`). Nothing is recorded, implied, or pre-answered:
analytics still requires an affirmative recorded choice, so
suppressing the **prompt** on the owner's own setup screens enables
no tracking. Recorded-choice rendering (including the re-open
mini-button) is unchanged everywhere, and a fresh public visitor
still gets the banner — proven live in the journey re-run (visitor
context on `/`) and by unit tests
(`tests/unit/consent-manager-first-run.test.tsx`, 6/6).

## UXF-032 — a real Publish button (P2, owner-added) — FIXED

New `src/modules/admin/PublishAction.tsx`, registered as a sidebar UI
field on the **content** collection only, immediately after Status.
It dispatches the native form's `status` field to `published` and
submits through `useForm().submit()` — the **same** transition and
save path as Status → published → Save (house pattern:
`DraftAutosave`). No direct API calls, no parallel publish logic, so
validation, site policy, locks, and canonical revisions apply
identically and the two paths cannot diverge. States are distinct,
per the product promises: **Publish** (draft), **Publish now**
(scheduled), **Publish changes** (live with unsaved edits), a
disabled in-flight state, "Published — live now." after a successful
publish, "Published — this page is live." with the button stepped
aside when live and unmodified, and a plain-language failure alert
("Publishing did not finish. Your edits are still here…"). The
Status select is untouched. Registration fall-out: the
progressive-disclosure field count moved 84 → 85 (the new
non-persisted UI field) and the admin import map gained the component
entry. Proven live in the journey re-run: button publish → PATCH 200
→ the document reads back `published` and serves publicly; after a
reload the editor shows the distinct live state ("Published — this
page is live.") with the button stepped aside — the form state the
Status select edits and the button's state cannot diverge, because
both read and write the one `status` field.

## Lane audit + remaining first-run backlog dispositions

The staged checklist was audited against the plan's UX-02 questions.
Setup's five steps map to the checklist (owner/passkey + recovery;
site name/identity; theme/starter; features; review). Only genuine
prerequisites block (passkey capability is checked up front; the
bootstrap token and owner email gate step 1). Choices carry plain
language, sensible defaults, and "can always wait" framing for
provider credentials; the draft persists across interruptions (now
correctly — UXF-033); `/guided-setup` separates orientation from
host provisioning and promises nothing about zero technical setup for
self-hosting. `/guided-setup` was read end to end: honest loading,
error, and empty states; a cross-site switch guard; plain-language
visibility choices; starter-install impact preview with explicit
confirmation; example-content removal as a two-step review naming
removals vs protected items. **No new findings** beyond UXF-036.

Dispositions of UX-00's first-run backlog:

- **UXF-033 — FIXED here** (above).
- **UXF-036 — FIXED here** (above).
- **UXF-032 — FIXED here** (above; pulled in from UX-07 by the owner).
- **UXF-028 — already FIXED in UX-00** (guided-setup loading heading);
  re-verified in this lane's journey.
- Every other UX-00 finding sits outside this lane's surfaces and
  keeps its UX-00 disposition (UXF-001 refunds UI → UX-10/HARD-06
  remains the program's one open P1).

## Journey re-run (dev-server vehicle)

`tests/browser/v1-ux02-first-run.spec.ts`: full first run on the
fixed tree — installation reset → `/setup` (no consent banner) →
passkey enrollment (WebAuthn virtual authenticator) + recovery codes
→ `/guided-setup` (no consent banner) → starter draft → **Publish
button** → public article serves → fresh visitor still gets the
consent banner. Screenshots at 360 / 768 / 1280 for setup, completion,
guided setup, editor, and the public article
(`raw/firstrun/`); journal at `raw/first-run-journal.json`.

Axe re-check (WCAG A/AA + 2.1/2.2 tags) on the touched surfaces:

- **`/setup` (owner, step 1): 0 violations** (26 passes) — matches
  UX-00's clean baseline for the surface; no regression.
- **`/guided-setup` (owner, loaded): 0 violations** (28 passes).
- **Editor (Payload admin): 27 nodes across 6 rules** — every sampled
  node is Payload/Lexical vendor chrome (react-select indicators,
  the Lexical editable region and toolbar, field descriptions, doc
  tabs); **none** is the new PublishAction, which is a plain named
  button. Vendor chrome belongs to the UXF-035/UX-14 line, not this
  lane.
- **Public article: 1 rule** — `color-contrast` on code spans
  (`.font-code > span`, 3 nodes): the UXF-029 muted-palette residual
  family, already filed to UX-05.

Dark-mode contrast remains unmeasured anywhere (UX-00's named blind
gap, unchanged); axe `incomplete` items were recorded in the journal,
not itemized.

## Gauntlet

Full gauntlet in CI order on the final tree (local; CI arbitrates
build/smoke/browser on the delivery PR):

- Fresh migrations: **PASS** (`test:migrations:fresh` on a clean DB).
- Seed: **PASS** (`db:seed`, fixture seed).
- Upgrade migrations: **PASS** — rehearsal state rc4-01
  (`20261126_120000_rc3_ce_monetization`) → current, zero data loss.
- `format:check` (repo-wide, every shipped file): **PASS**.
- `lint`: **PASS**. `typecheck`: **PASS**.
- Unit: **3,529 / 3,529** (414 files) — UX-00's 3,518 plus the 11 new
  tests (5 saver + 6 consent).
- Integration: **978 passed, 19 skipped, 0 failed** (997, 175 files).
- Browser (dev-server vehicle): `v1-ux02-setup-draft.spec.ts` **2/2**;
  `v1-ux02-first-run.spec.ts` **PASS** (full journey, above).
- UX ledger checker: **PASS** (90 areas, CSV + MD agree).

## Rig notes

- Browser legs used the dev-server vehicle (RC4-07/14 pattern);
  CI arbitrates build/smoke/browser on the delivery PR.
- A VM replacement landed mid-lane (uptime reset): Postgres was
  restored (PG 16, stock defaults) and the journey re-run from a
  clean reset; the partial first attempt's evidence was discarded
  except the editor screenshots, which the re-run supersedes.
- One cold-`.next` Turbopack font-resolution failure (rig, not
  product) was cured by warming the compile before the run.
