# UX2-00 — Dependencies and in-flight work

**Baseline audited:** `b28b5b59ae0424ebfd4bb838a77af9080a4c0ef8` (GitHub main,
fetched 2026-12-12 ~17:50 CT; merge of PR #308, Video Studio P1 clip-slip).
**Delta origin:** RC4 freeze `2c8783fde410e686c113228c437b6eaa40ee3ca4`
(merge of PR #196, RC4-16) — the exact SHA the Volume I UX-BACKLOG froze at.
253 commits separate the two pins.

## In-flight (not in the audited tree)

| Item                                                                                                      | State at audit time                      | UX2 consequence                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR #312 — SITE-04 completion sweep + CE-05 portability fixes (branch `v1-site-04-stack`, head `dbd8d072`) | OPEN, unmerged, CI running               | Its files (SITE-04 evidence suites, portability module changes, CE-05 round-trip test) are NOT in this baseline. UX2-04/11 surfaces touched by it (portability, launch/site-health evidence) must be re-diffed when it merges; no UX2 verdict in this pass depends on it. |
| PR #300 (SITE-02 tranche 2)                                                                               | MERGED (`934d5853`) before this baseline | In scope of this audit; the pack's A13 freeze note for #300 is discharged.                                                                                                                                                                                                |
| PR #307 (Video Studio P1 project model), PR #308 (P1 clip-slip)                                           | MERGED before this baseline              | P1 is in the tree as an in-progress phase; inventoried as such (RESULT §7). A13 freeze note discharged for #307; successor P1 PRs remain the dots' lane — UX2-06 must re-pin when the phase set the owner accepts has landed.                                             |
| Dots' V1 lanes (V1-37 recovery PRs #304/#305/#306)                                                        | MERGED before this baseline              | Receipts reconciled in RESULT §5; UX2-14 reuses them only if the candidate still matches at its run time.                                                                                                                                                                 |

## Standing external dependencies (cannot be closed by UX2 code work)

| Dependency                                                             | Blocks                                                                                                                                   | Owner                                                                          |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Consenting human participants + isolated staging candidate             | UX-16 human validation; UX2-15; the independent V1-05 create/publish proof                                                               | Owner (recruitment + staging authorization)                                    |
| Independent reviewer who is not the fix author                         | UX-17 final acceptance; UX2-16 exit audit                                                                                                | Owner designates                                                               |
| 26 RC4 provider/authorization legs (accounts, keys, live receipts)     | Area-level E3 claims that several UX journeys cross (payments live mode, social live delivery, newsletter live sending, etc.)            | Owner — see `unblock-19-owner-list-2026-12-12.md` in the RC release goal files |
| One public host (two installs)                                         | #54 wallet live leg, #56 public IPFS readback, #69 public federation, #70 Renegade-to-Renegade public leg — all have UX-visible surfaces | Owner (hosting purchase/pilot still HELD)                                      |
| CE-06 bundle-gate wiring patch upload (workflow file)                  | The ≤150 KB initial-JS verdict (PERF budget) that UX2-13/14 cite                                                                         | Owner uploads via GitHub web UI                                                |
| Real devices / assistive-tech environments (NVDA, VoiceOver, TalkBack) | UX2-13 full accessibility evidence                                                                                                       | Owner / UX2-15 escalation                                                      |
| Competitor trial accounts                                              | SITE-04 CE-01 competitor legs, PX-16                                                                                                     | Owner                                                                          |

## Lane-ownership dependencies inside UX2

- UX2-01 owns the operator shell contract; UX2-04/05/11 build on it — do not
  start shell consumers before UX2-01's contract lands.
- UX2-02 owns shared state primitives; UX2-03 owns persistence patterns.
  Domain lanes (04–11) adopt, never fork, per the pack §4 notes.
- UX2-05 (creator) depends on the A05/A06 reproduction in this pass
  (RESULT §4) and on UX2-03's persistence contract for the repair.
- UX2-06 depends on the Video Studio phase set being declared landed by its
  owning lane (dots); P1's internal wiring state is theirs to state.
- UX2-16 is a barrier: any code change after its pin invalidates the
  affected proof and forces a re-pin.

## Environment notes for this pass

- Audit rig: shared ~6 GB VM; VM was replaced (fresh boot) immediately
  before this pass. Production build intentionally NOT RUN (read-only pass;
  build is CI-arbitrated per standing practice).
- Runtime reproduction of A05 in a live browser against seeded sites was
  scoped but is recorded as a test-plan item (test-plan.md TP-A05) rather
  than executed in this pass; the source-level reproduction (RESULT §4) is
  exact and the browser leg is assigned to UX2-03/05 acceptance, where the
  pack places the repair.
