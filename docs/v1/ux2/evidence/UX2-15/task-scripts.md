# UX2-15 — Outcome-only task scripts

**Status: PREPARED / NOT RUN.** No participant has been given any of
these tasks.

**How to use:** the facilitator reads the **Task (outcome)** text —
nothing else. The script deliberately names no menus, buttons, routes or
steps (protocol §5). The success definition, fixture and cross-references
are facilitator/scorer material, **not** read aloud. Tasks draw from the
UX2-00 `journeys.csv` journey set (J-/JX- IDs) and the Volume I critical
tasks (`docs/v1/ux/UX-CRITICAL-TASKS-AND-GOALS.md`, CT- IDs).

Fixture codes refer to `fixtures.md`: **FIX-BLOG** (minimal blog),
**FIX-CREATOR** (creator/community site), **FIX-MERCHANT** (merchant
site).

---

## Creator

### T-CRE-01 — Create, publish, and find the public page (the V1-05 leg)

- **Task (outcome):** "You have a new site. Create a page that welcomes
  visitors and says what this site is about, publish it, and then show
  me where a visitor on the public internet would read it."
- **Role/cohort:** creator (also runnable as the standalone **V1-05
  independent proof** with a single independent operator, per
  `docs/v1/UX-DEPENDENCY-CORRECTION.md` §V1-05 — separate receipt, not
  a cohort data point).
- **Success definition:** a new page exists in a published state; the
  participant opens its **public URL as an unauthenticated visitor**
  and the published content is what they wrote; the product's own UI
  reports the saved/published state truthfully. Unassisted = no
  facilitator intervention of any kind.
- **Fixture:** FIX-BLOG in its reset state; participant issued the
  site-owner/creator test account. No page pre-created for them.
- **Cross-references:** J-06, JX-01; CT-02. V1-05 gate leg.

### T-CRE-02 — Publish an article and find it again later

- **Task (outcome):** "Write and publish a short article about a topic
  of your choice. Then leave it, come back, find that same article, and
  change its title."
- **Success definition:** the article is published and publicly
  readable; on return the participant locates the same article (not a
  duplicate) and the title change is persisted and visible publicly.
- **Fixture:** FIX-BLOG reset state, creator account.
- **Cross-references:** J-07, J-08; CT-03.

### T-CRE-03 — Podcast / catalog journey

- **Task (outcome):** "Your show already has some past episodes here.
  Add a new episode from the audio file provided, publish it, and show
  me where a listener would find and play it."
- **Success definition:** the episode is attached to the correct show
  (no duplicate show/catalog created), is published, and the public
  destination plays the actual provided audio; the original file is
  retained unmodified.
- **Fixture:** FIX-CREATOR reset state, which pre-seeds one show with
  existing episodes and supplies one synthetic audio file for upload.
- **Cross-references:** J-11, JX-03; CT-06. (Video Studio phases are
  inventoried separately by UX2-06 and are not part of this task.)

### T-CRE-04 — Subscribe / campaign leg

- **Task (outcome):** "Tell your audience about the piece you just
  published: set up an email to your subscribers about it and get it
  ready to send at a time you choose tomorrow morning."
- **Success definition:** a campaign/newsletter draft exists addressed
  to the seeded subscriber list, contains the published item, and is
  scheduled (or test-sent to the sandbox sink) with the product showing
  the true per-destination state — a draft is never presented as sent,
  and no live email is sent. Consent state of the seeded list is
  respected (no consent granted implicitly by any import step used).
- **Fixture:** FIX-CREATOR reset state with a seeded synthetic
  subscriber list and a non-live email sink; creator/audience-manager
  account.
- **Cross-references:** J-12, J-13, JX-04; CT-07, CT-08.

## Merchant

### T-MER-01 — Purchase and refund

- **Task (outcome, part A — as the shop's customer):** "Buy the seeded
  product from this shop and complete checkout."
- **Task (outcome, part B — as the merchant):** "That order needs to be
  refunded. Refund the whole order and show me the state the customer
  and the shop's records are left in."
- **Success definition:** part A produces a durable sandbox order with
  the exact seeded price/totals and a receipt; part B produces exactly
  one refund against that order (replay or double-submit does not
  refund twice), the order/entitlement state reflects the refund, and
  amounts shown match the sandbox provider record.
- **Fixture:** FIX-MERCHANT reset state: one seeded product with stock,
  sandbox payment provider in test mode, merchant account and a
  separate customer account (or guest checkout if that is the seeded
  configuration — recorded on the scoring sheet).
- **Cross-references:** J-14, J-15, J-16, JX-06; CT-09, CT-10, CT-22.

### T-MER-02 — Booking leg

- **Task (outcome, part A — as the customer):** "Book the seeded
  service for the time slot you are given, and complete checkout."
- **Task (outcome, part B — as the merchant):** "The customer can't
  make it. Cancel that booking the way the shop supports, and show me
  what happened to the slot and the payment."
- **Success definition:** a durable booking holds the exact slot
  (no double-booking of the last slot); after cancellation the slot's
  availability and the payment/refund state match the canonical records
  and what each side's UI reports.
- **Fixture:** FIX-MERCHANT reset state with one seeded bookable service
  and a constrained slot calendar (including a near-full day), sandbox
  payments, merchant + customer accounts.
- **Cross-references:** JX-06 (booking variant); CT-09 family.
  Note: the V1-29 booking-to-checkout seam was filed as a design
  proposal, "not acceptance" (UX2-00 §4) — if the seeded booking flow
  cannot be completed on the pinned candidate, the task is recorded
  **failed/blocked with the gap named**, not worked around by the
  facilitator.

## Visitor / member

### T-VIS-01 — Discover, join, interact

- **Task (outcome):** "Starting from this site's public home page, find
  something about [seeded topic], sign up as a member, and join the
  conversation about it."
- **Success definition:** starting unauthenticated, the participant
  finds the seeded content via the site's own navigation/search (not a
  given URL), completes member sign-up, and posts a reply/comment that
  persists and is visible with the correct public/member visibility.
- **Fixture:** FIX-CREATOR reset state: seeded public content on the
  named topic, one open community room/space, member sign-up enabled.
- **Cross-references:** J-18, J-25, JX-05; CT-11. UX-01's moderated
  tree-testing questions (navigation naming/grouping) are observed
  opportunistically during this task's discover phase and noted in the
  feedback column — they are not separate tasks and carry no separate
  gate.

### T-VIS-02 — Visitor purchase as a guest journey

- **Task (outcome):** "You don't have an account here. Find the seeded
  product, and buy it."
- **Success definition:** the visitor reaches the product from the
  public site, completes sandbox checkout in the seeded guest/member
  configuration, and can state from the product's own confirmation what
  they bought, for how much, and what happens next.
- **Fixture:** FIX-MERCHANT reset state (shared with T-MER-01 part A
  where the same participant does both; otherwise reset between them).
- **Cross-references:** J-16, JX-06.

## Community moderation

### T-MOD-01 — Join and moderate

- **Task (outcome, part A — as a member):** "Join this room and post
  the message you are given." (The given message is the seeded
  reportable content.)
- **Task (outcome, part B — as the moderator):** "A member has reported
  a message in this room. Deal with the report the way you think this
  site intends, and check what each person involved can now see."
- **Success definition:** the report reaches the moderator through the
  product's own surfaces; the moderation action taken is the one the
  participant intended (consequences understood before confirming);
  afterwards the reporter's, author's and an uninvolved member's views
  match the canonical moderation state — no forbidden content leaks via
  preview, search or notification.
- **Fixture:** FIX-CREATOR reset state with a seeded room, member and
  moderator accounts, and the reportable-message card supplied by the
  facilitator at part A.
- **Cross-references:** J-18, J-19, JX-05; CT-11, CT-12.

## Operator

### T-OPS-01 — Operator recovery leg

- **Task (outcome):** "Something has gone wrong: [the seeded failed
  operation]. Find out what state things are actually in, and get the
  site back to a correct state using the tools the product gives you —
  without using a terminal."
- **Success definition:** the participant identifies the authoritative
  state from the product's own health/diagnostics surfaces (not a
  guess), performs the supported recovery (safe retry, rollback, or
  isolated restore per the seeded scenario), and verifies the recovered
  state publicly; no silent double-mutation results from the recovery.
- **Fixture:** FIX-BLOG variant seeded with one failed operation with a
  recoverable checkpoint (per the UX-13 operator-journey semantics:
  site transfer vs whole-install recovery kept distinct; the scenario
  card names which one is seeded — facilitator material only).
  Operator/owner account.
- **Cross-references:** J-04, JX-08; CT-17 family. UX2-14 drilled the
  automated half of these recoveries; this leg measures whether a
  human operator can drive them.
