# V1-CREATOR-01 local evidence and V1-16 result

**V1-16 integration is BLOCKED. INV-10 persisted policy edit FAILS.** Product evidence comes from `5e690b05ae9f44c824026e4196fa6db89adb01b9`. See the [baseline](BASELINE.md), [requirement trace](RESEARCH.md), [integration approach](DESIGN.md), [machine-readable checks](results.json) and [remaining work](NEXT.md).

| Scope                   | Observed result                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| INV-10 scale and replay | A synthetic 20-year history comprising 3 series and 240 works staged without writing visible items. Apply persisted 80 with 160 remaining. Resume created 160 and skipped 80. Replay created 0, updated 0 and skipped 240. Export contained all 240. A 2026 title search returned 6 rows to an anonymous viewer and 9 with controlled entitlement. The other site had zero rows. |
| INV-10 policy edit      | Changing one existing row from free to member with the same key and title produced `review`, updated 0 and left 1 anonymous result. The classifier sees the existing title as a collision. The item checksum also stays unchanged for policy-only edits. Both checks need attention in the integration.                                                                          |
| INV-02                  | 7 existing PostgreSQL/handler tests passed, including waitlist promotion, last-seat concurrency and entitlement denial. The page controls and authorized roster remain open.                                                                                                                                                                                                     |
| CE-12                   | The existing opt-in/out discovery regression and synthetic 10-show calculation passed. Multi-show operator access and the full offer/publication journey remain open.                                                                                                                                                                                                            |

The synthetic series represent archived works and do not create canonical shows, publish site content or offer a real entitlement. The database test passes its controlled entitlement as input to the projection.

## Test receipts

- Lockfile install, fresh migrations (194 with idempotent reapply) and typecheck exited 0.
- Six focused unit files passed all 49 tests.
- The broader Windows unit invocation exited 1 with 3,767 passed, 16 failed and 19 skipped. It also reported one unhandled Harper WASM error. Failures included FFmpeg process fixtures and Windows path/checksum handling. The attempted filename filters left the default `tests/unit` selector active.
- The Windows PostgreSQL run exited 1 with 96 passed, 1 failed and 4 skipped in 19 files. The only failure was the new policy-edit probe. The skips covered the browser/transport or FFmpeg-dependent paths selected by those suites.
- The initial Linux full unit invocation exited 1 with 3,790 passed, 2 failed and 10 skipped across 6 failed files. The Windows Git archive converted files to CRLF, and the Linux image lacked `xz`. Re-exporting affected sources with LF and adding the tools yielded 51 of 51 tests across all six failed files. The corrected run was targeted.
- Linux FFmpeg and PostgreSQL passed 6 of 6 guest conform and clip-render integration tests. This covered the two FFmpeg-dependent guest tests skipped on Windows.
- Raw Windows integration and typecheck logs, plus the Linux logs, are in the worktree's `scratch/v1-creator-01/` directory. The results JSON records the commands, file set and available hashes.

To replay the isolated probe, copy [the fixture](catalog-probe.integration.ts.txt) to `tests/integration/v1-16-isolated-catalog-probe.integration.test.ts` and select that file with `npm run test:integration -- tests/integration/v1-16-isolated-catalog-probe.integration.test.ts` against a dedicated disposable, migrated `*_release_acceptance` database. The fixture expects zero visible results after the policy edit. The baseline fails that assertion. Remove the temporary fixture from the CI-discovered directory after replay.

## Downstream observations

- [V1-17 podcast production and migration](../V1-17/RESULT.md)
- [V1-18 media and livestream production](../V1-18/RESULT.md)
- [V1-19 creator monetization and touring](../V1-19/RESULT.md)
- [V1-20 community and fan experiences](../V1-20/RESULT.md)

This branch contains evidence and the disposable probe. Normal browser operations, live-provider checks and an independent reviewer receipt remain outstanding.
