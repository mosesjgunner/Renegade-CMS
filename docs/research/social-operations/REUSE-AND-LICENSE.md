# SOI-01 — Open-Source Reuse and License Review

**Date:** 2026-12-15 · **Scope:** license + architecture-pattern review of
the three candidates named in SOI-00 §2 (Postiz, Mixpost, Chatwoot).
**Rule for this pass:** no code was imported, vendored, or copied. The
decisions below are the frozen starting position; any future import
requires a per-file provenance record and an ADR at the time of import
(charter §2), plus maintainer/legal approval where obligations could
conflict with the managed-hosting license terms.

License facts were checked 2026-12-15 against the projects' public
repositories and documentation. Exact tagged-source inspection is
repeated at any future import decision — a license observed today is not
a license guaranteed at import time.

## Decisions

| Candidate                       | License (SPDX)                                                                     | Stack                                              | Decision                                                                   |
| ------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------- |
| Postiz (`gitroomhq/postiz-app`) | `AGPL-3.0-only` (repo LICENSE: GNU AGPL v3)                                        | TypeScript monorepo; PostgreSQL + Redis + Temporal | **Patterns only**                                                          |
| Mixpost (`inovector/mixpost`)   | `MIT` (Lite repository)                                                            | PHP/Laravel package + Vue                          | **Patterns only**                                                          |
| Chatwoot (`chatwoot/chatwoot`)  | `MIT` outside `enterprise/`; `LicenseRef-Chatwoot-Enterprise` inside `enterprise/` | Ruby on Rails + PostgreSQL + Redis + Sidekiq       | **Patterns only** (MIT-core behavior); **`enterprise/` rejected outright** |

## Postiz — patterns only

- License is compatible in kind (Renegade is AGPL-3.0-or-later), so the
  barrier is architectural, not legal: Postiz's runtime requires Redis
  and Temporal, which the charter forbids importing (PostgreSQL-only,
  no second queue). It therefore cannot be a dependency.
- Pattern value: adapter test fixtures, media-pipeline shapes, and
  queue/calendar test scenarios for a 30+-network scheduler. These are
  design references for SOI-02/03/06 test corpora.
- Caution recorded: Postiz has a visible history of severe security
  advisories; it is a pattern source, never a trust reference.
- If a future pass proposes importing a discrete component: file-level
  provenance + SPDX record + ADR, and confirmation that the component
  carries no Redis/Temporal runtime assumption.

## Mixpost — patterns only

- The public repository is the **Lite** edition under MIT; the features
  a reader might most want (broader networks, engagement tools,
  multi-tenancy, webhooks) are Mixpost Pro/Enterprise — commercial code
  that is not in the repository and not MIT. Any reuse assessment that
  treats "Mixpost" as one MIT codebase is wrong.
- Stack is PHP/Laravel: not integrable as a dependency in this codebase
  regardless of license.
- Pattern value: lightweight queue-slot and calendar scheduling UX —
  a reference for SOI-06's calendar/queue work (which builds on the
  existing scheduler, not on Mixpost).
- Activity note: the Lite repo's release cadence is slow (v2.6.0,
  2026-03); pattern freshness should be re-checked if consulted later.

## Chatwoot — patterns only; enterprise directory rejected

- Everything outside `enterprise/` is MIT; everything inside it —
  including Captain (AI), SLA policies, SAML, custom roles, and audit
  logs — is under the Chatwoot Enterprise License (production use
  requires a paid subscription; modifications belong to Chatwoot).
  **No file from `enterprise/` may be read for implementation, copied,
  or adapted in SOI.** The features SOI needs from that list (SLA,
  audit, AI assist) are built natively on Renegade's existing seams
  (BASELINE #11, #16, #17).
- Stack is Ruby + Redis + Sidekiq: not a dependency candidate.
- Pattern value (from the MIT core's documented behavior): conversation
  assignment and auto-assignment rules, team routing, lifecycle states
  (open/pending/resolved), private notes, canned responses, business
  hours — the design vocabulary for SOI-05's inbox, implemented
  originally against Renegade's contracts.

## Standing rules for all future reuse

1. Prefer official provider SDKs only after bundle/maintenance/security/
   license review; native HTTP through `socialFetch` is the default
   (charter §2).
2. No scraping wrappers that evade provider terms, ever.
3. Any import lands with: exact tag/commit, SPDX identifier, file-level
   provenance list, an ADR, and a security-history check — or it does
   not land.
4. Research candidates are not approved dependencies. This document is
   the complete list of what SOI-01 approved: **patterns, and nothing
   else.**
