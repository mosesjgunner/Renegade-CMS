# SOI-01 — Audit, Requirements, Competitive and Provider Research

**Program:** SOI — Social Operations & Intelligence (SOI-00)
**Deliverable:** SOI-00 charter §7 pass SOI-01; acceptance SOI-00 §12
A01–A03 (see `../TEST-MATRIX.md`)
**Scope of this document:** The complete execution record for the SOI-01
pass, written to match what was audited. SOI-01 is an audit pass:
documentation and frozen contract records only — no product code, no
migrations, no live provider contact.

## Baseline record

| Field               | Value                                                                                                                                                                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repository          | https://github.com/mosesjgunner/Renegade-CMS                                                                                                                                                                                                                                                                        |
| Base commit         | `5f1efb5d9519742b05f4c070b5eb79a77110ef75` — refs/gh/main at lane start (includes CSI #327/#330, ACQ-01A **not** merged, CSI-04 **not** merged)                                                                                                                                                                     |
| Branch              | `soi-01-audit` (local only; pushes/merges are the owner's)                                                                                                                                                                                                                                                          |
| Founding docs       | SOI-00 charter (adopted by the owner 2026-12-15, "Adopt SOI, fire the audit first"; filed at `~/workspace/goals/renegade-cmos-rc-release/files/soi-00-social-operations-charter-2026-12-15.md`); CSI-00 baseline audit + CSI-03 provider capability record; ACQ-01A baseline (from PR #334's branch, cross-checked) |
| Adoption boundaries | Inbox adoption reverses the Aug 2026 social-MVP boundary (owner's decision). Listening is the bounded form only; enterprise/data-corpus listening is not adopted. SOI-11 paid social remains optional and off.                                                                                                      |
| Dependency gate     | SOI build waves queue behind ACQ B–G. SOI-01 disturbs nothing in flight: PR #331 (CSI-04) and PR #334 (ACQ-01A) are reconciled in writing in `../BASELINE.md`.                                                                                                                                                      |

## What was delivered

All under `docs/research/social-operations/`:

| File                   | Contents                                                                                                                                                                                                                                                                                              |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BASELINE.md`          | Fresh-HEAD audit: 43-row REUSE/EXTEND/MISSING/BLOCKED classification with code evidence, in-flight reconciliation, five corrections to charter claims, biggest missing items named                                                                                                                    |
| `CAPABILITY-MATRIX.md` | 16-channel × 7-action manifest skeleton with proof levels, per-network gates, and a binding refresh protocol                                                                                                                                                                                          |
| `THREAT-MODEL.md`      | Charter §11 failure model with per-row audit status + five audit additions (raw-fetch SSRF bypass, remote-actor projection bypass, analytics-route integrity defect, inert admission cap, retired inbox projection)                                                                                   |
| `REUSE-AND-LICENSE.md` | Postiz / Mixpost / Chatwoot: SPDX identifiers recorded; all three **patterns only**; Chatwoot `enterprise/` rejected outright; no code imported                                                                                                                                                       |
| `OWNER-APPROVALS.md`   | Per-provider inbound gates, the callback/relay problem with an ADR placeholder (no design adopted), seven open owner questions Q1–Q7                                                                                                                                                                  |
| `CONTRACTS.md`         | Charter §5 contracts frozen: capability snapshot (EXTEND), inbound envelope, external participant, conversation/item, outbound action intent + state machine, sync checkpoint, bounded listening, metric observation, budget ledger — each mapped to its existing equivalent or named as a new record |
| `TEST-MATRIX.md`       | A01–A03 discharged at audit level; A04–A44 mapped to owning subpasses; standing test discipline                                                                                                                                                                                                       |

## Headline findings

1. **The outbound half is real and deep.** Contracts, enqueue, the
   durable executor with receipts and unknown-quarantine, the credential
   vault and earned-health verification, and the Command Center UI are
   all REUSE (BASELINE rows 1–9). SOI builds the inbound half onto a
   spine that already knows how to be honest about delivery.
2. **The inbound half is zero.** No webhook receiver, no polling, no
   comment/mention ingestion, no reply or moderation method on any of
   the 12 adapters, no record that can hold an inbound item, no inbox
   UI (rows 28–33). This is the build, in SOI-02/03/05 order.
3. **The federation runtime is the inbound pattern donor** — signed
   ingress, key pinning, dedupe, durable-before-ACK already exist for
   ActivityPub (row 14), and the member inbox + moderation workflow
   (rows 10–11) supply the operator-side patterns. Neither is a unified
   external inbox, and the audit records exactly where each stops.
4. **Social analytics is the weakest seam** (row 21): ingestion unwired,
   four adapters returning hard-zero stubs, and an admin route
   aggregating fields the collection does not define. SOI-09 inherits a
   defect fix, not just a build.
5. **Two preconditions are easy to miss:** the per-account API spend
   ledger does not exist (row 36) and gates all X inbound work; and 8
   adapters bypass the SSRF boundary (THREAT-MODEL #1) — no adapter
   gains an inbound method before it moves onto `socialFetch`.

## Verification

- Every charter §2/§3/§4 claim was either confirmed in code at the base
  SHA or corrected in `BASELINE.md` §Corrections.
- Every file path cited in the deliverables was opened or listed during
  the audit; absence claims carry their search evidence in `BASELINE.md`.
- License facts checked 2026-12-15 against the projects' public
  repositories (see `REUSE-AND-LICENSE.md`).
- No product code changed; no migration exists to prove. Format check
  on the new files is run at delivery (Prettier, repo-pinned).

## Entry conditions for SOI-02 (recommended)

1. PR #331 and PR #334 merged, or the SOI-02 branch deliberately pinned
   against them with the reconciliation written into its pass file
   (BASELINE rows 23/29/43 re-checked either way).
2. Owner answers **Q3** (Meta app strategy / callback posture) —
   SOI-02's receiver design cannot freeze without it. The polling path
   can be designed before the answer; the webhook path cannot.
3. This contract freeze accepted as the SOI-02 design input (any change
   goes through an ADR per `CONTRACTS.md`).
4. The synthetic fixture corpus (public/private events, edits, deletes,
   failures) is scoped as SOI-02's first deliverable, per charter §7.
5. Module placement decided at entry: inbound extends the existing
   `social` module (registry, Lean profile behavior unchanged) unless
   the SOI-02 audit finds a reason to split — recorded either way.
