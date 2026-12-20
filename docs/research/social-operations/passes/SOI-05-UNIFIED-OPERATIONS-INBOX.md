# SOI-05 — Unified operations inbox and team workflows

**Date:** 2026-12-19 · **Base:** `20d32257` (Merge PR #368, SOI-04)
**Charter:** SOI-00 §7 SOI-05 · **Acceptance:** A16–A19
**Pre-clear:** `soi05-preclear-2026-12-18` — defaults ADOPTED by
Matthew 2026-12-18 16:44 CT (solo-creator-first, team furniture
hidden until enabled, phone drilldown primary, DM content never
in notifications/search, no bulk external send, saved replies
in / AI drafts after SOI-08, no $8/$14 tier gates in this pass).

## Step 1 — SOI-04 post-merge union verification (owed from #368)

PR #368 merged as `20d32257`; second parent is the delivered
remote head `31bad8e7` (tree `edebc18f`). The merge's first
parent `4c7d5f4b` carries the dots' loyalty sweep that landed in
the same window (#364 loyalty-test-payment-handoff, #365
loyalty-member-wallet, #366 loyalty-admin-rules, #367
loyalty-checkout-selection). `git merge-tree` of the two parents
reproduces the merged main tree `a18c9aec` exactly — the union
is proven, not assumed. File-level: 25 of SOI-04's 26 files are
byte-identical in merged main; the 26th,
`docs/rc4/privileged-call-baseline.json`, is a strict superset —
SOI-04's action-intents entry (count 9→10) intact, plus the
loyalty admin-route entry from #366. Nothing of SOI-04's was
dropped. `src/migrations/index.ts` on merged main carries
SOI-02's `20261217_120000`, SOI-03's `20261217_180000`, all five
loyalty entries, and SOI-04's `20261218_120000_soi04_google_business_network`
in timestamp order.

## Scope as ruled

In: the inbox UI mounted in the Social Command Center (not a
second admin product); queue lifecycle over SOI-02's projected
conversations; per-staff unread; staff notes; tags; priority;
assignment with compare-and-set; snooze with the explicit
reopen rule; saved replies and signatures; saved views; bulk
assign/tag/resolve; team furniture (business hours, SLA,
round-robin suggestion, escalation settings) built whole but
hidden until a site enables it; restricted export; explicit
consented member linking.

Out, by ruling: WhatsApp (its own slice immediately after this
pass, per the Dec 18 adoption — NOT built here); AI drafts
(after SOI-08); tier gates (SOI-12 packaging); bulk external
send (prohibited, no toggle — pre-clear #4); auto-created
members/subscribers (A19).

## What was built

### Stores (migration `20261219_120000_soi05_inbox`, 219-chain)

Five new collections, all claimed by the social module in the
registry manifest (a Lean install registers none of them):

- `social-inbox-read-states` — per-staff unread: `readThroughAt`
  marker + explicit `markedUnread`, unique per (user,
  conversation).
- `social-saved-replies` — saved replies and per-staff
  signatures (`kind`). No AI drafts are stored here.
- `social-inbox-views` — saved filter sets (owner-scoped unless
  `shared`). A view stores filters only; the service re-applies
  grant scoping on every read, so a view can never widen access.
- `social-inbox-settings` — one row per site: `teamFeaturesEnabled`
  (default false) + business-hours / SLA / routing / escalation
  JSON.
- `social-inbox-audit` — append-only staff action audit
  (assign/status/snooze/note/tag/priority/read/bulk/export/
  link/settings), written by the service behind its gates.

Plus `social_conversations.snoozed_until` (additive column on a
post-baseline SOI-02 collection; no upgrade sentinel covers it).

Registry golden moves 261 → 266 collections (Lean unchanged
86/1/30); two hand-justified privileged-call baseline entries
(inbox service overrideAccess ×28, inbox admin route ×1).

### Service — `src/modules/social/inbox.ts`

- **List** scoped to the operator's authorized sites; filters
  (site/account/network/channel/status/assignee/unassigned/
  priority/tag/unread/unresolved/search). Search matches
  participant identity and thread metadata only — never message
  bodies, so a DM cannot leak by existing in search results.
- **Previews** come from `inbox-rules.previewForConversation`:
  direct conversations and private/note/deleted items preview
  as null — the list shows who and when, never what.
- **Transitions are compare-and-set** on the conversation
  version (`assign/unassign/open/pending/snooze/resolve/reopen`):
  a stale version is an `InboxConflictError` (route: HTTP 409),
  never a silent overwrite. Tags and priority are CAS too.
- **Notes** are interaction items with direction `note`, always
  private, authored via the service — the items collection stays
  create-closed at the API level.
- **Bulk** validates against the `inbox-rules` whitelist
  (assign/tag/resolve, explicit selection, cap 100) and applies
  per-row CAS with per-row conflict reporting. There is no bulk
  send path in the service at all.
- **Round-robin suggestion** (team furniture): least-loaded
  eligible user under the configured capacity; advisory only.
- **Saved replies/views/settings** CRUD with the scoping above;
  signatures are personal (list/delete restricted to author).
- **Member linking** requires a stated consent basis, records
  `linkProvenance`, verifies the member exists — and creates
  nothing (A19). Unlink clears both fields.
- **Export** returns metadata + public bodies; private bodies
  and staff notes are withheld unless `exportIncludesPrivate`
  (global owner AND explicit request). The export is audited.

### Pure modules

- `inbox-sla.ts` — business-minutes and SLA due-time math over
  an explicit schedule (IANA timezone via Intl, holidays,
  per-weekday windows), DST-correct on both 2026 transitions;
  calendar-time fallback when no usable schedule exists.
  `assessSla` computes first-response/resolution due + breach.
- `inbox-rules.ts` — preview redaction, per-staff unread,
  reopen decision, effective status (expired snooze reads as
  open), unresolved set, bulk whitelist, export rule, advisory
  duplicate detection (same participant + same normalized body
  in another conversation inside 10 minutes; flags, never
  merges).

### Projection change — `inbound.ts`

The explicit reopen rule now covers snoozed conversations as
well as resolved ones: a new inbound item reopens the
conversation and clears `snoozedUntil` (the counterparty acted;
the message wins over the snooze). Proven end-to-end in the
integration suite through `projectNormalizedItem`.

### API — `/api/admin/social/inbox`

GET list/detail behind `resolveOperatorGrantContext`; POST
dispatches transitions, tags, priority, notes, mark-read, bulk,
assign-next, saved replies, views, settings, link/unlink and
export. Replies are NOT sent from this route — outbound still
goes through the SOI-03/04 action-intent family on
`/api/admin/social/inbound`, so approval, capability
re-evaluation and honest receipts stay in one place.

### UI — `SocialInboxPanel` in the Social Command Center

- Queue list with the full filter set + saved views; unread
  marker per operator; SLA chip only when the site's team
  features are on (breach in red, due time otherwise).
- Thread view: items with notes visually distinct and labeled
  staff-only, private badges, tombstones for deleted items,
  provider receipts shown as returned; advisory duplicate
  warning when the detector fires.
- Composer: reply target selection per item, saved-reply
  picker, signature append, reply-window (`policyExpiresAt`)
  display; creates an action intent, then approve / queue /
  send / reconcile / cancel controls render the intent's real
  state and completion kind.
- Queue controls: assign/unassign, pending, snooze (datetime),
  resolve with reason, reopen, mark unread, priority, tags —
  all CAS-backed; a 409 surfaces as a conflict banner with a
  reload action, never a silent failure.
- Bulk bar on explicit checkbox selection: assign/tag/resolve
  only, with the standing note that bulk send does not exist.
- Mobile drilldown is the primary layout proof: below 760px
  the grid collapses to list → conversation with a back
  button; desktop is the split view. Controls are native
  buttons/inputs/selects with aria-labels throughout
  (keyboard-operable by construction).
- Settings + saved-reply managers live in collapsed sections;
  team settings render their editors only when enabled.

## Acceptance gates (charter §12)

| Gate | Evidence                                                                                                                                                                                                                                                                                                                                                                                 | Status                                      |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| A16  | Inbox supports queue/filter/thread/reply/note/assignment/resolve + mobile/keyboard at the service + component level (integration suite drives every flow through the service the UI calls; the panel is native-control based with a drilldown layout). Browser-level proof is CI's production gate on this PR — not run locally (production builds are CI's job on this VM).             | **Pass (harness)** — browser leg pending CI |
| A17  | CAS conflict proven in integration (second agent on a stale version → `InboxConflictError`); snooze + projection reopen proven end-to-end; SLA/business-hours incl. both DST transitions proven in unit tests (31 pure-module tests). Two-agent conflict E2E at browser level is CI's gate.                                                                                              | **Pass (harness)** — browser leg pending CI |
| A18  | Per-staff unread isolation, DM preview/search non-leak, note privacy and export withholding all proven in integration against real Payload + PostgreSQL. SSE: the inbox adds no new event surface — it reads the SOI-02 projection, whose `realtime-events` hints are site-scoped; no private content is placed in any payload this pass emits (list rows carry no private body at all). | **Pass (harness)**                          |
| A19  | Export restrictions proven both directions (withheld by default; global-owner + explicit request includes, audited). Member linking requires a basis, records provenance, and the member count proves linking creates no member. No auto-create path exists in the service.                                                                                                              | **Pass (harness)**                          |

## Verification

Local gauntlet on the final tree (production build and browser
gate are CI's stages):

- Unit: full suite **5,202 tests / 578 files, all passing**
  (SOI-04's tree was 5,171/576; the +31/+2 is exactly this
  pass's two new pure-module suites: SLA/DST, preview
  redaction, unread, reopen, bulk whitelist, export rule,
  duplicates, filter normalization).
- Integration: `soi05-inbox` **12/12** on the migrations-built
  `soi05_release_acceptance` DB; the neighbor suites re-run
  against the same tree for the projection change — SOI-02
  12/12, SOI-03 3/3, SOI-04 3/3, SOI-13A 8/8 (26/26).
- Migrations: fresh PASS (219 in one chain, incl.
  `20261219_120000_soi05_inbox`) + upgrade PASS, zero data loss.
- Typecheck, repo lint on changed files, prettier on the final
  tree: clean. Privileged-call ratchet: PASS with the two
  hand-justified entries above. Registry golden updated
  deliberately (266) with the payload-domains slug list.

## Owner-gated smoke procedure (live leg — owner's hands only)

1. On a live install with the social module on, connect one
   account and let one public comment and one DM arrive.
2. Open Admin → Social: the inbox lists both; the DM row shows
   no message text.
3. Open the DM, reply, approve the intent, send; confirm the
   receipt shown is the provider's and the outbound item is
   marked private.
4. Resolve the public thread from a second staff account while
   the first has it open; the first account's next action must
   meet the conflict banner, not an overwrite.
5. On a phone-width screen, run list → conversation → reply →
   back end to end.

## Honest gaps

- No live provider proof (owner-gated, above). No production
  build or browser-gate run locally — CI arbitrates both on
  this PR, as with SOI-03/04.
- SLA "episode start" is the conversation's `lastInboundAt`
  and resolution time is the row's `updatedAt` when resolved —
  honest approximations for display chips, not a reporting
  system of record (care metrics are SOI-09's A31).
- Duplicate detection is advisory and same-account only.
- Escalation settings are stored and shaped but no background
  job acts on them yet; breach surfacing is display-level
  (chips), consistent with this pass's scope. Round-robin is a
  suggestion, never an auto-assignment.
- Search does not match message bodies by design (A18); a
  content search over public items is a possible later
  addition, deliberately not built here.
