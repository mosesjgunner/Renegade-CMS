# RC5 acceptance tracker (not v1.0 sign-off)

The release requirements remain [V1-37 through V1-39](../V1-00/requirements.json).
RC5 is the testable release-candidate target. A green lab run is evidence for the tested journey, not permission to tag, launch, or declare v1.0. The owner will test the candidate and decides whether and when to tag or publish.

## V1-37: integrated acceptance lab

- The existing [17C image workflow](../../../../.github/workflows/rc1-17c.yml) builds the production images for its exact checkout and starts disposable, loopback-bound stacks. The production-worker probe now restores the entire PostgreSQL archive into a newly created database, checks its migration inventory, extracts media into an empty directory and compares the recovered bytes. A fresh Payload process reads and edits a restored site; the source retains the original value. It reports the candidate build SHA via the backup manifest and workflow receipt.
- This probe exercises the shipped image, the worker backup command and recovered application data. It does **not** exercise operator login on the restored Compose stack, an encrypted off-host archive, or independent verification against a frozen tag. Record those separately; ordinary source CI is not Docker-image proof.
- To finish the gate: record the exact checked-out SHA and artifact digest, initial fixture, trace, final assertions and reviewer for each adopted journey. Rerun the affected interrupted-import, worker replay, checkout retry and restore journeys on the frozen candidate, preserving PASS, FAIL and NOT VERIFIED separately. Track the explicitly inherited HARD-14, PERF-14, TPL-05 and HOST-08 evidence.

## V1-38: independent pilots (not verified)

No purchase, participant contact, migration, or live cutover is part of the lab run. With the owner's permission and an approved candidate/environment:

1. Have a consenting independent operator buy or provision through the adopted pilot path, launch a site and do normal work without coaching. Record the approved terms, any intervention and any unresolved issue.
2. Rehearse an authorized representative customer migration and record approval, data/media/URL comparisons, restore and rollback. Demonstrate that the pilot can leave with a usable export and a restore on a separate installation.
3. Record actual pilot counts, hosting and transaction costs, operator time and reserves. The owner ratifies the minimum pilot evidence and terms. Synthetic tests do not count as participants or receipts.

## V1-39: final independent audit (HOLD)

Draft the audit before freeze; the independent reviewer and Harbor decide its technical verdict on the same frozen SHA. Require V1-37 and V1-38 receipts, artifact signatures and digests, independent restore, and the inherited gates in the machine ledger, including impacted UX-17 replay. The [RC4 ledger](../../../rc4/RC4-90-AREA-LEDGER.csv) is separate from the V1 prompt count; its pre-rehearsal snapshot shows 63 PASS, 26 BLOCKED and one IN PROGRESS, not 90 accepted. Reconcile all exclusions explicitly; only a documented owner-approved scope amendment can change the required scope. Keep a GO/HOLD with evidence and blockers; publication and the production launch remain the owner's calls.
