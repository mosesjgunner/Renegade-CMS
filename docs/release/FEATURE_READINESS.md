# Renegade CMS feature readiness

**This page no longer carries its own readiness inventory.** Earlier versions of this file were the release source of truth for public feature claims, scored in a retired readiness vocabulary (VERIFIED / EXPERIMENTAL / CONTRACT ONLY …) during the September–October 2026 pass era. Those inventories are historical. Keeping a second, older picture beside the current one is how the documentation contradicted itself, so the inventory that used to live here is retired rather than updated.

## The single source of truth

Per-area proof for the current product lives in exactly one place: the [RC3 90-area ledger](../rc3/RC3-90-AREA-LEDGER.md) (with its [CSV twin](../rc3/RC3-90-AREA-LEDGER.csv)). The ledger scores all 90 feature areas on the evidence ladder:

- **E0** — concept only; nothing built
- **E1** — first proof: mounted and demonstrable
- **E2** — connected workflow, proven end to end in a test environment
- **E3** — supported operational use, backed by evidence
- **E4** — mature
- **NOT VERIFIED** — the honest label where proof was never run

## Where RC3 exited (November 27, 2026)

From the [RC3 exit review](../rc3/evidence/RC3-25/RESULT.md) — verdict **CONDITIONAL GO: the RC3 chapter closes**:

| Level        | Areas               |
| ------------ | ------------------- |
| E3           | 4                   |
| E2           | 61 whole, 4 in part |
| E1           | 15 whole, 2 in part |
| E0           | 5                   |
| NOT VERIFIED | 1                   |
| E4           | 0                   |

The conditions are named, not hidden: five owner decisions carry into RC4 by name (Neo4j keep-or-cut; the grammar engine; the import name-collision policy; the member-standing enforcement flip; the federation public-interop label), managed hosting is decided (a halfway build in RC4), and the blocked live legs — real-account social posting, a real YouTube upload, TikTok's app approval, live money movement — stay labeled blocked until they are actually run.

RC4's gate is all 90 areas at evidence-backed E3, no exclusions. Until RC4 rebaselines the ledger, the distribution above is the readiness picture: if any other document disagrees with the ledger, the ledger is right and the other document is stale.
