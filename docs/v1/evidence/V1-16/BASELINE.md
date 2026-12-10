# V1-16 baseline

The Creator program is assigned to this Codex session. HARD and PERF remain separate programs.

- Master plan SHA-256: `ce1a7c3d761fe41f91230286d65062342d3d4fb93b00c2eab990c035df3ace19`.
- Source: `5e690b05ae9f44c824026e4196fa6db89adb01b9` (local `main` and remote HEAD agreed).
- Isolated worktree: `v1-creator-01-work`, branch `v1-creator-01-local`, initially clean.
- Runtime: Node 24.19.0, npm 11.17.0, Next.js 16.4.5, Payload 3.90.2, PostgreSQL 17.6, Vitest 3.2.7. Dependency install used the committed lockfile.
- Database: temporary localhost container `v1creator01-proof-postgres`, dedicated synthetic `v1creator01_release_acceptance` DB. No source repository deployment, live provider, customer data or production database was used.
- Work mode: source discovery and isolated regression/prototype. The other numbered creator packets share this source baseline.

## Inherited contracts

| Contract       | Evidence at the baseline                                                                                                                                                                                                                                                                 |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V1-04          | [Result](../V1-04/RESULT.md) records an extension retry failure and a blocked integrated packet. No replacement scoped receipt was found.                                                                                                                                                |
| V1-06          | [SITE-01 catalog baseline](../../site/evidence/SITE-01-PHASE-0/CAT-00/RESULT.md) and [contract freeze](../../site/evidence/SITE-01-PHASE-0/CAT-01/RESULT.md) exist. No V1-06 completion receipt was found for the catalog's site/theme discovery integration.                            |
| V1-08          | No scoped page/template/publish receipt for the catalog's site output was found.                                                                                                                                                                                                         |
| HARD-01/06/07  | [Identity boundaries](../../hard/evidence/HARD-01/RESULT.md), [data integrity](../../hard/evidence/HARD-06/RESULT.md) and [worker durability](../../hard/evidence/HARD-07/RESULT.md) have checked-in historical results. The relevant catalog/RSVP paths were selected for local replay. |
| V1-02/05/27/29 | The later prompts require scoped HARD/PERF, UX, commerce and booking contracts. The [UX correction](../../UX-DEPENDENCY-CORRECTION.md) supersedes the handoff's Dec 8 premise for V1-05. No V1-27/29 completion receipt was found.                                                       |
