# Renegade 1.0 UX dependency correction

This corrects the Dec 8 premise across the active plans. Historical snapshots record what was believed at the time; they are not current UX acceptance. This change does not reassign Muse's lanes, remove any required proof, or report new product test results. V1-05 remains an evidence alias, not a new implementation pass.

## UX work status and acceptance evidence

Latest owner update (Dec 9, Central time): **UX-16 is the only UX work item still undone.** Other UX implementation is owner-reported done; this is not an independent pass on the frozen release candidate. This status supersedes the earlier snapshot shipped with the refreshed plans.

| Lane  | Current state                                                            | Deciding evidence                                                                                                                                                                                                                                  |
| ----- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| UX-15 | Done per owner; exact-candidate receipt not verified here                | Measure time to useful action alongside PERF on an identified candidate. Exercise mobile throttling, offline/reconnect, reload, multiple tabs and resource pressure. Verify saved work and authoritative status survive.                           |
| UX-16 | **Undone**; automated regression and help/docs work can move             | Human validation is **BLOCKED / NOT RUN** until consenting representative participants and a staging candidate are available. Use neutral tasks, report actual assistance and errors, and retest P0/P1. Automation never counts as human evidence. |
| UX-17 | Done per owner as a work item; final independent acceptance not verified | Independent reviewer replays the required high-risk journeys and accessibility checks on the frozen artifact and reviews UX-15/16 receipts. No applicable unproven mandatory journey can be marked PASS.                                           |

## Four V1-05 consumers

Each named product prompt keeps its existing acceptance and other dependencies. Reuse a matching receipt or run the scoped proof; a missing scoped prerequisite blocks only the integration or acceptance that depends on it. Read-only and isolated work can proceed.

| Consumer                                  | Scoped UX references              | Required proof in addition to existing product checks                                                                                                                                                                 |
| ----------------------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V1-07 — Visual site builder               | UX-07, UX-14, UX-15               | At 375/768/1440px, create, save, reopen, preview, undo and publish a native page; check keyboard/focus, no overflow, and no loss of saved work after reload or reconnect.                                             |
| V1-10 — Site administration and ownership | UX-02, UX-04, UX-13, UX-14, UX-15 | An owner changes branding/navigation/redirects and recovers a failed configuration without a terminal; confirm role isolation, readable errors, disabled-mode behavior and no secret leak in export.                  |
| V1-20 — Community and fan experiences     | UX-11, UX-14, UX-15               | Exercise room access, revoked/blocked roles and moderation, plus chat reconnect and durable history under a representative network interruption.                                                                      |
| V1-22 — Email Studio                      | UX-09, UX-14, UX-15               | Compose and preview HTML/text, recover a draft after reload/reconnect, and verify review, scope, authoritative result and safe retry against a non-live sink. Existing consent and live delivery gates stay separate. |

## Independent create-and-publish proof (V1-05)

**Current state: BLOCKED / NOT RUN.** Track this gate separately from the UX-16 cohort study so it can run as soon as its own prerequisites exist. Moving it does not waive UX-16, UX-17, accessibility, or any separate live hosting/purchase proof.

1. Pin a staging build SHA and artifact, deployment profile, test role and fixture. Use a synthetic site on a pre-authorized environment with a public-facing preview endpoint; do not touch customer data or real transactions.
2. Ask an independent human operator to create and publish a page on the site and find its public URL. Give the goal only, not the steps. A coaching intervention is recorded as assisted, not a pass.
3. Verify published output as an unauthenticated visitor and confirm the UI reports the authoritative saved/published state. Capture viewport, timing, actual errors and interventions, and an artifact/reference without personal data. Record browser, axe, keyboard/focus and human screen-reader evidence separately as required by V1-05; automation never substitutes for the operator.
4. If blocked, name the missing operator, candidate or environment. If attempted and unsuccessful, record FAIL and retest after remediation. A passing operator receipt is not a UX-16 cohort study, UX-17 verdict, or managed-hosting launch proof.

V1-37 can prepare and run independent lab checks, but integrated UX acceptance remains pending. V1-39 stays **HOLD** until independent UX-17 and required evidence pass on the release candidate.

Sources: the Core V1-05 overlay, the UX master UX-15–17 sections, the active Site/Creator/Marketing/Release prompts, and the preserved [V1-00 machine ledger](evidence/V1-00/requirements.json). Pair this correction with the refreshed master-plan set.
