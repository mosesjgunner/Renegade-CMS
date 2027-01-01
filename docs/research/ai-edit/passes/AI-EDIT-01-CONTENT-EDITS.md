# AI-EDIT-01 — AI-assisted editing, slice 1 (content edits)

**Program:** AI-assisted editing (pre-clear adopted Dec 28, 2026 — all seven defaults as written)
**Deliverable:** A phone-primary, owner-key editing surface on the existing AI gateway: prompt → draft → hash-bound approve → apply (drafts only) → undo, with a per-call spend ledger and a gated email-in mirror.
**Scope of this document:** What was built, what it proves, and what it honestly does not. Layout overhauls, commerce/payment settings, and member/permission changes are NOT in this slice and are refused in code.

## Baseline record

| Field         | Value                                                                                                                 |
| ------------- | --------------------------------------------------------------------------------------------------------------------- |
| Repository    | https://github.com/mosesjgunner/Renegade-CMS                                                                          |
| Base commit   | `efdc71aa` — "Merge pull request #426" (main at lane start)                                                           |
| Branch        | `ai-edit-slice-1` (local only; pushes/merges are the owner's)                                                         |
| Founding docs | `ai-edit-preclear-2026-12-22` (the seven defaults, adopted Dec 28, 2026); the existing AI gateway (`src/modules/ai/`) |

## The seven defaults, as built

1. **Owner keys, owner bill.** Drafting runs only through an active
   `ai-connections` connection the owner configured (adapters:
   `ai.openai-compatible` + `ai.ollama` only — no Anthropic, no
   Gemini added). AiStudio's connection form now includes
   `ai-edit.content` in the connection's allowed tasks. No usable
   connection = the request records `no-provider` and the surface
   says so in plain words; there is no stub or fake draft path.
2. **Draft → preview → approve → undo. Never auto-publish.**
   `aiEditDraftHash` (SHA-256 over site, kind, target, target
   version, and the canonical proposal — the SOI-06 hash-binding
   discipline) binds approval to the exact draft shown; a wrong
   hash or a target changed since drafting refuses the apply.
   Targets must already be drafts, creates land as drafts, and
   `status` is not a writable field anywhere in the flow. Undo
   restores the before-snapshot captured at draft time (a created
   draft is deleted).
3. **Email-in is a gated mirror only.** `intakeAiEditEmail`
   refuses any sender that is not an owner/administrator account
   with access to that site, before any record exists. An
   allowlisted request is stored `awaiting-email-confirmation`
   with only the SHA-256 hash of a one-time, one-hour confirmation
   token; drafting is impossible until `confirmAiEditEmail`
   consumes the token, and confirmation alone never applies
   anything — the resulting draft still needs in-admin approval.
   The primary surface is the in-admin/phone prompt.
4. **Slice 1 = content edits only.** `assertAiEditScope` (used by
   both the gateway validator and apply) accepts only
   `update-content` / `create-content` / `swap-image` over title,
   summary, SEO title/description, body text, and a hero image
   from the owner's own same-site library. Layout, status,
   commerce/payment, member and permission keys are refused.
5. **Spend cap + ledger before first call.** Before any provider
   call, a row is reserved in the new `ai-edit-spend` ledger
   (social §9 shape: unique intent key `ai-edit:<requestId>`,
   reserve → settle at actuals / waived / unknown; no retry can
   double-spend) and the existing gateway budget lease reserves
   the worst case against the owner's per-task + monthly caps.
   Cap hit records `no-budget`; the surface pauses and the site
   is untouched. `aiEditMonthLedger` sums committed spend.
6. **Solo-creator-first, phone-primary UI.** `/admin/ai-edit`:
   one prompt box, one optional target field, big Approve /
   Discard / Undo buttons (56px), and a history rendered in plain
   words (`aiEditHistoryLine`). No team/agency approval furniture.
7. **Ungated.** No tier check exists anywhere in the module,
   routes, or collections. The collections join the AI floor
   family in `module-registry.ts` on the recorded reasoning
   (inert until the owner connects a key).

## What the pass builds

- `src/modules/ai-edit/contracts.ts` — scope gate, draft hash,
  token hash, email allowlist, plain-text→Lexical, apply/undo
  shapes, plain-words history. Pure; unit-tested without a DB.
- `src/modules/ai-edit/service.ts` — drafting (gateway + budget
  lease + ledger), hash-bound approve, decline, undo, email
  intake/confirm, history.
- Gateway: new registered task `ai-edit.content`
  (`ai.text.structured`, inputs `ai-edit-request` + `article`)
  with its own instruction and scope validation in
  `validateProposalOutput`. The gateway still never writes.
- Collections (floor, registered via the integrations domain):
  `ai-edit-requests`, `ai-edit-spend` in `src/collections/Ai.ts`.
- Migration `20261228_120000_ai_edit_slice1` — additive only,
  chained after the verified tail
  `20261226_180000_location_google_embed`. No baseline
  (`20260914_110000`) collection gains a column, so the
  upgrade-migration sentinel rule is not triggered (the upgrade
  gate still ran — see gauntlet in the delivery report).
- Routes: `POST/GET /api/admin/ai-edit`,
  `PATCH /api/admin/ai-edit/[id]`,
  `POST /api/admin/ai-edit/email`,
  `POST /api/admin/ai-edit/email/confirm`.
- UI: `src/modules/admin/AiEditPanel.tsx` at `/admin/ai-edit`;
  AiStudio connection form allows the new task.
- Tests: `tests/unit/ai-edit-contracts.test.ts`,
  `tests/integration/ai-edit-slice1.integration.test.ts`
  (fake loopback Ollama, the SOI-08/RC321 pattern).

## Deviations from the recon plan

- The draft record is a new collection (`ai-edit-requests`)
  rather than a reuse of `ai-proposals`: proposals carry no
  before-snapshot, prompt, source, or email-confirmation state,
  and undo needs all four. The existing proposal flow for studio
  workflows is untouched.
- The spend ledger is its own collection (`ai-edit-spend`)
  rather than a reuse of `social-api-spend`: that ledger is keyed
  to social accounts/networks and drives the X/WhatsApp caps
  (SOI-08 records the same reasoning). Its shape — unique intent
  key, reserve/settle, month sums — is reused exactly.

## Honest gaps

- No live provider proof: the integration proof uses a fake
  loopback Ollama, like every prior AI pass. A real owner key has
  never been run against this surface.
- The email intake route returns the confirmation token to the
  calling mail pipeline for delivery as the magic link; wiring a
  specific inbound mail transport to that route is deployment
  work, not built here. No token is ever shown on a surface.
- Body edits replace the whole body with plain-text paragraphs
  (the proposal shape is plain text by design); rich formatting
  inside an edited body is not preserved — the before-snapshot
  undo restores it exactly.
- Production build, boot smoke and browser journeys were not run
  locally (VM memory rule); CI arbitrates them.

## V3 re-lift record (Dec 31, 2026)

- Re-lifted onto current main `9c026cdc` (CARP-00..04, engine qualification,
  CI repair #451, dots' GUI-00C #449, APP-01B repair #454) as branch
  `ai-edit-slice-1-v3`, one commit. Delta: 24 files, +2,298/−5 class — the
  original 23 plus `tests/unit/extension-fit-a10.test.ts`, whose A10 floor
  counts moved 87 → 89 for the slice's two floor collections (the test now
  names the AI-EDIT delta; no source behavior changed).
- Conflicts resolved preserving both sides: migrations index (ai-edit entry
  last, after `20261229_080000_app_builder_artifacts`; the migration's own
  filename/name unchanged), module-registry counts (Lean 89/1/30, all-modules
  295/2/67), payload-domains expected-collections string (main's list plus
  `ai-edit-requests ai-edit-spend` after `ai-proposals`). Auto-merged shared
  files swept: privileged-call baseline = main's 748 entries + the slice's 5
  = 753; golden fixture and payload-domain slugs carry both sides.
- Migration is additive-only (two NEW tables); no baseline-era collection
  gains a column, so no verify-upgrade-migration sentinel conversion applies.
- Solo gauntlet on this tree: fresh migrations PASS, seed PASS, upgrade
  migrations PASS (zero data loss), format PASS, lint PASS, typecheck PASS,
  full unit 667 files / 6,135 tests PASS (after the A10 count fix; the four
  affected files re-ran 71/71), full integration 299 files / 1,572 tests with
  the slice's own file PASS (3/3) and five non-slice failures each classified
  with proof (two 60-second box-speed timeouts that pass with headroom or on
  CI, one ffprobe/FFmpeg-9.1 environment reading, one past-dated snooze
  fixture under the VM clock, one shared-database collision that passes
  12/12 standalone on a fresh database).
- Still no live-provider proof; first live test remains the owner's own site.
