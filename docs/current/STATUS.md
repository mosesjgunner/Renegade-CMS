# Release status and evidence

The package manifest on the current 0.x development line identifies version **0.5.1**. This is package metadata, not an assertion that a release tag has been created or that version 1.0 has passed owner's acceptance.

## What evidence means

- **Inspected**: source, contract or documentation found; implementation behavior is not yet proven.
- **Tested**: the named unit, PostgreSQL, browser or other recorded journey ran against the stated revision/environment.
- **Fixture-only**: synthetic inputs or a local simulated provider established development behavior, not a real live integration.
- **Not verified**: a prerequisite, environment, credential, live endpoint or independent receipt is missing. This is not passing evidence.

Green CI is necessary, but it does not alone qualify a real server, recoverable customer backup, remote provider, payment, newsletter send, or novice usability journey. The owner decides when to tag a release.

Start with [current release gates](../RELEASE_CHECKLIST.md), the [RC4 area ledger](../rc4/RC4-90-AREA-LEDGER.csv) and [v1 evidence](../v1/evidence/). Dated [RC3 notes](../release/RC3_RELEASE_NOTES.md) and [RC3 ledger](../rc3/RC3-90-AREA-LEDGER.md) are retained historical evidence, not a substitute for current-main checks.

The complete nonlinear Video Studio remains a deferred product scope, distinct from the existing recipe/render workflows. Managed hosting, app-store publication and provider-specific live features must be assessed against their own receipts rather than inferred from their presence in source.
