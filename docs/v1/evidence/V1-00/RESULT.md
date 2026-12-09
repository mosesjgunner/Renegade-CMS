# V1-00 result

**Local baseline and ownership checks: PASS. Integrated acceptance: BLOCKED.**

- Reconciled 90/90 areas exactly once, 40 V1 IDs, 50 inherited producer lanes, all 18 recovered INV IDs and 26 provider legs. No missing V1 dependency, cycle, duplicate owner or disagreement between historical RC4 and UX ledger status. No historical row promoted.
- npm clean install passed with a writable cache. Fresh PostgreSQL 17 migration acceptance, RC4 ledger gate and import-cycle ratchet passed on the RC4-tagged source. Exact branch, drift and CI observations are in [BASELINE.md](BASELINE.md). Logs and lock/source provenance are fingerprinted in [results.json](results.json).
- CE-00 and ADMIN-00 recovered and mapped. Broad real-provider receipts, separate V1-BUG-01 reconciliation, full current role/path exercise, exact-candidate producer/independent evidence and independent review remain open. This is not a GO decision.
- Changed only new V1-00 evidence files. Revert their docs-only commit if necessary; there is no runtime, schema, workflow or environment change to roll back.

Recheck with `python3 docs/v1/evidence/V1-00/verify-baseline.py`. On the docs handoff base, `npm run check:privileged-calls` and formatting of the new Markdown/JSON passed.

Validation used CSV joins, exact key-set comparison, prerequisite graph walk, path existence checks, preservation of source values and targeted local gates. The complete per-area source requirements remain in the original ledger and the supplemental launch gates remain linked by stable prompt ID.
