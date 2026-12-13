# UX2 DELIVERY — Volume II composition: RESULT

**Branch:** `v1-ux2-volume-ii-delivery` (local only; nothing pushed —
the push is the owner's tap).
**Base:** fresh GitHub main `195c715300c355e3acf16aae0c544cc0e84cdb25`
(merge of PR #314; PR #312 confirmed inside at `666103a4`).
**Composition:** 15 lane commits cherry-picked onto the base, in lane
order with the P0 repair first. Zero cherry-pick conflicts.

| #   | Lane   | Lane commit (original branch) | Composed commit | Contents                                                                 |
| --- | ------ | ----------------------------- | --------------- | ------------------------------------------------------------------------ |
| 1   | UX2-03 | `c55ce577`                    | `e4a08f6b`      | **P0 UX2F-004 repaired** — unsaved-work protection in CreatorWorkspace   |
| 2   | UX2-00 | `2bfede7c`                    | `8cb73758`      | Delta audit + journey map (evidence)                                     |
| 3   | UX2-01 | `b270c209`                    | `1264a763`      | Grouped operator nav, truthful current marker, visible site failure      |
| 4   | UX2-02 | `78319028`                    | `587cb1c4`      | Shared surface-state kit + save-state dirty, 5 surface adoptions         |
| 5   | UX2-04 | `db50e008`                    | `738db18c`      | SITE journey proofs incl. #312 re-diff (evidence)                        |
| 6   | UX2-05 | `f14bfbfd`                    | `b84d0e2c`      | Studio nav discoverability, INV-02 RSVP controls/roster, UXF-055 gates   |
| 7   | UX2-07 | `157827b9`                    | `7bb81e92`      | Room journey proofs; UXF-013 verified already-implemented (evidence)     |
| 8   | UX2-08 | `ed04c13e`                    | `2c653383`      | UXF-007/008/009/025 verified closed; V1-23 legs proven (evidence)        |
| 9   | UX2-09 | `b047fe0d`                    | `2cb39db8`      | Commerce journey proofs vs V1-27/28 receipts (evidence)                  |
| 10  | UX2-10 | `3d352434`                    | `2f57e18c`      | UXF-023/024 verified closed; revoke trigger label fix                    |
| 11  | UX2-11 | `07cb26f8`                    | `99a254d3`      | Data-fed migration confirmations (UXF-012); launch unknown-state fix     |
| 12  | UX2-12 | `fb20854b`                    | `cd3dd081`      | Public journey proofs on changed surfaces (evidence)                     |
| 13  | UX2-13 | `32286f97`                    | `bc77bfd6`      | 320px overflow fixes (UXF-034); contrast residual (UXF-029); UXF-035 obs |
| 14  | UX2-14 | `054600dc`                    | `7473448e`      | Continuity drills + failure-state contract matrix (evidence)             |
| 15  | UX2-15 | `a01c0907`                    | `c7a8da82`      | Human validation study instruments — PREPARED / NOT RUN                  |

**Held out of this composition (by design):** UX2-06 (gated on the
dots' Video Studio phase declaration), UX2-16 (independent exit audit —
runs last, on the frozen candidate only), and the
CreatorWorkspace-dependent remainders of UX2-02/UX2-05 (kit adoption on
CreatorWorkspace, TP-A06 failure drills) which waited on UX2-03 and are
now unblocked for a follow-up lane.

## Verification on THIS composed tree (all serial, solo)

- `npm run format:check` (repo-wide, exactly as CI) — **PASS**, clean.
- `NODE_OPTIONS=--max-old-space-size=4096 npm run typecheck` — **PASS**.
- Unit `npx vitest run tests/unit` — **531 files / 4,730 tests, all
  passed** (the union of every lane's tests).
- Integration (dedicated migrated DBs, 196/196 each): cre01-studio 2/2,
  CE-05 portability round-trip 5/5, rc315b rooms 18/18, rc409 commerce
  11/11, uxi13 wrong-site 7/7, integrations-admin-api 15/15, CX-03
  launch center 3/3, rc406 events RSVP 7/7 — **68/68**.
- Browser (dev-server vehicle): TP-A05 (UX2-03's P0 acceptance spec)
  **1 passed**; UX2-13 a11y sweep spec **1 passed**. TP-A05's first two
  attempts on this tree failed on rig grounds only (an OOM kill inside
  the run; then cold dev-server compiles outlasting the in-test waits —
  the `/api/creator-studio` route probed directly returned its 401 in
  7.4s and the spec passed on the warm-cache rerun). No product
  assertion failed in any attempt.
- **Production build — NOT RUN** (this rig OOMs production builds; CI
  arbitrates on the push). Browser legs that require the standalone
  production vehicle remain NOT RUN for the same reason, per lane
  RESULTs.
- Merge-tree verdict against fresh `refs/gh/main` is recorded in the
  coordinator's morning board (computed after the final fetch, below
  this commit).

Per-lane detail lives in each `docs/v1/ux2/evidence/UX2-*/RESULT.md`.
