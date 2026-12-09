# V1-04 integration proposal

Keep the core module registry as the authority for built-in profiles. Keep reviewed extension manifests, the capability registry and the persisted extension lifecycle as the authority for installed tools/providers. Preserve existing semver, capability/permission, scoped filtering, uninstall and portability semantics. Do not add a second registry/model or blanket REST/GraphQL parity.

For the confirmed upgrade-retry gap, compare:

1. **One atomic store transaction where the extension effect and progress can share the same PostgreSQL commit.** Prefer for native data changes if Harbor and Muse verify the existing store and migration contract can pass the transaction/repository context. A rollback leaves no partial native write, so retry may safely rerun.
2. **Explicit durable progress under the existing execution-lock/journal contracts** for separately committed effects. A progress-only checkpoint written after a non-transactional side effect leaves a crash window; require idempotent operation identity or reconciliation. No silent blind replay and no claim that an arbitrary external callback is atomic.
3. **Document unsupported upgrades and reject before starting** when neither guarantee is available. Prefer fail-closed over advertising a managed migration that can duplicate effects.

Keep the old version active until the candidate is committed, preserve data across disable/re-enable, report ambiguous state as such, and verify durable sentinels and retry/restart behavior locally. Add a supported two-version export/import journey using the existing portability tooling; check selected data, config ownership, and omission of vault secrets. Tests can be developed in isolated fixtures while access/worker integration receipts are pending; changes to shared code need owner arbitration.

For graph, recommend a non-gating, opt-in read projection only after a narrowly approved workload proves value. Deferring the external projection completely is the lowest-cost valid alternative. A mandatory graph store creates recovery and Lean dependency risk, and is not proposed. PostgreSQL remains canonical; projection loss must be recoverable and core public/editorial reads must pass without it. Custom-fields expansion remains a separate decision.
