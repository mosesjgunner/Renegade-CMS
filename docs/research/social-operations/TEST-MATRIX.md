# SOI-01 — Test Matrix

**Date:** 2026-12-15 · **Base:** `5f1efb5d`
**Purpose:** map every SOI-00 §12 acceptance gate to its owning subpass
and its evidence type. SOI-01 fully discharges A01–A03 at the audit
level; executable proof for architecture claims lands at SOI-02 entry
(noted per gate). All other gates are mapped, not attempted.

Evidence vocabulary (charter §6): `local/harness`, `live tested`,
`assisted`, `blocked`, `not attempted` — kept distinct in every later
pass file. A gate may be reported BLOCKED with a precise reason; it may
never be reported passed on mocks (charter A15/A43).

## This pass: A01–A03

| Gate | Requirement                                                                                                                                                     | SOI-01 evidence                                                                                                                                                                                                                | Status                                                                                                                                                                                                       |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A01  | Fresh-HEAD audit identifies every reuse/extend/missing seam, CSI/ACQ dependencies, evidence grades; no duplicate scheduler or queue                             | `BASELINE.md` master classification (43 rows, each with a code path at `5f1efb5d`); reconciliation table for #331/#334/ACQ; the audit found one queue (Payload jobs) and one scheduler spine, and SOI reuses both              | **Pass (audit level)**                                                                                                                                                                                       |
| A02  | Dated provider/action matrix with official sources, scopes, policy, quota/cost, eligibility, data restrictions, owner gate; license sign-off for any code reuse | `CAPABILITY-MATRIX.md` (dated 2026-12-15, CSI-03 record inherited for publish, refresh protocol binding on later passes); `REUSE-AND-LICENSE.md` (three candidates decided: patterns only, no import); `OWNER-APPROVALS.md` §A | **Pass (skeleton level)** — exact endpoint/scope refresh is a binding pre-condition of SOI-03/04 tranches, per the matrix's refresh protocol                                                                 |
| A03  | Threat model, schema/access contracts, module boundaries, PostgreSQL-only architecture approved; Lean boot unaffected                                           | `THREAT-MODEL.md` (§11 backbone + 5 audit additions); `CONTRACTS.md` (§5 semantics frozen, mapped to existing records or named as new); no new infrastructure anywhere in the contracts                                        | **Pass (documentation level)** — "Lean boot unaffected" is an architecture-review assertion in this pass; its executable proof (Lean-profile boot with the inbound module absent) is a **SOI-02 entry gate** |

## Forward map: A04–A44 by owning subpass

| Subpass                                             | Gates                        | Notes                                                                                                                                                                                                                                                              |
| --------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SOI-02 — durable inbound runtime                    | A04, A05, A06, A07, A08      | Webhook persist-before-ACK, dedupe/tombstone/replay, checkpoint discipline, revocation/deletion lifecycle, SSRF/attachment/tenant negative tests. Fixture corpus (synthetic public/private events, edits, deletes, failures) is built in this pass per charter §7. |
| SOI-03 — public engagement, tranche one             | A09, A10, A11, A12           | Bluesky, Mastodon, YouTube, then Meta Pages/IG. A12 (publishing/CSI regression) is re-run by every later adapter pass.                                                                                                                                             |
| SOI-04 — remaining networks + private conversations | A10, A11, A13, A14, A15      | A15 (per-network smoke plan + held approvals) is owned here and refreshed by SOI-12. Business-channel connectors per OWNER-APPROVALS Q4.                                                                                                                           |
| SOI-05 — unified inbox + team workflows             | A16, A17, A18, A19           | Two-agent conflict E2E (A17) and no-leak proofs (A18) are browser-level, on the mounted Command Center surface.                                                                                                                                                    |
| SOI-06 — publishing parity + agency workspace       | A20, A21, A22                | Gap-only against CSI/ACQ; bulk CSV and calendar land here (BASELINE #34).                                                                                                                                                                                          |
| SOI-07 — listening (bounded)                        | A23, A24, A25, A26           | A26 includes the cost-cap and vendor-disable proofs; scope is the adopted bounded form only (`BASELINE.md` header).                                                                                                                                                |
| SOI-08 — assisted engagement + automation           | A27, A28, A29                | Includes the inbound-item automation trigger (BASELINE #23) and prompt-injection evaluation corpus. Posture per OWNER-APPROVALS Q6.                                                                                                                                |
| SOI-09 — analytics + decision support               | A30, A31, A32, A33           | A32 joins to ACQ's trusted first-party events; shared seams with ACQ-01F have one owner (OWNER-APPROVALS Q7). Wires BASELINE #21.                                                                                                                                  |
| SOI-10 — advocacy bridge                            | A34, A35                     | Reuses ACQ-01E contracts as they land; no duplicate referral/share build.                                                                                                                                                                                          |
| SOI-11 — paid + reputation extensions (optional)    | A36, A37, A38                | Optional and off by default (adoption record). No gate here blocks the core release.                                                                                                                                                                               |
| SOI-12 — productization + release                   | A39, A40, A41, A42, A43, A44 | A43 (real provider smoke per marketed operation) consumes the owner legs in `OWNER-APPROVALS.md` §A; A44 is the final verdict with the capability ledger.                                                                                                          |

## Standing test discipline (all subpasses)

- Fresh-DB and upgrade-DB paths both exercised for any migration
  (charter §12 preamble); generated types, registry goldens, and
  ratchet changes ride in the same PR with narrow justifications —
  never a wholesale baseline regeneration.
- Any new Payload job task slug or enum value ships its migration in
  the same delivery (the CSI-04 `social-digest` lesson).
- Failure injection is part of acceptance, not an extra: duplicate
  callbacks, worker restart mid-send, revoked tokens, provider 429s,
  and unknown outcomes appear in the fixture corpus from SOI-02 on.
