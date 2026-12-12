# SITE-04 CE-01 — RESULT (Renegade-side fixture builds)

**Packet:** CE-01 — competitive reconstruction and parity teardown.
**Base:** tranche-2 delivery commit `09ca9147` (PR #300 tree; PX-10/11/
13/14 in tree). **Branch:** `v1-site-04-completion-sweep`. One parked
local commit; no push, no PR.
**Verdict:** the three mandatory fixtures **build end-to-end through
the customer install path and match their briefs** — Renegade side
only. Competitor matched builds are an **OWNER LEG** (trial accounts)
and are **NOT RUN**; this packet makes **no parity claim**.

## What ran

`tests/integration/site04-ce01-fixtures.integration.test.ts` on a
dedicated `site04sweep_release_acceptance` DB (195/195 migrations),
via `node scripts/run-integration.mjs`: **5/5 PASS** (~17 s).

| Leg                           | Verdict | Evidence                                                                                                                                                                                                                                                                                                                   |
| ----------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F01 build (local-services)    | PASS    | Preflight not refused; install success; post-install verification `verified` with zero failed checks; every declared published page present as content; every declared layout/template/pattern/global present by name; every primary nav href resolves to an installed surface; quote form resolves for its own site only. |
| F02 build (restaurant-cafe)   | PASS    | Same brief-compliance battery, all green.                                                                                                                                                                                                                                                                                  |
| F03 build (creator-portfolio) | PASS    | Same battery, all green (gallery template + declared portfolio content present; commission form resolves).                                                                                                                                                                                                                 |
| F01 mandatory lead leg        | PASS    | Quote submission → intake actions completed → contact with the submitted email at status `lead` + an open `form-intake` workflow task referencing the submission.                                                                                                                                                          |
| F02 honesty leg               | PASS    | Declared intake actions are exactly {create-contact, create-task}; a submission records the request (contact + follow-up task) and **zero** records exist in any booking/reservation-named collection. No false confirmed booking.                                                                                         |

## Classifications (CE-00 §2.3 vocabulary, Renegade side)

| Fixture requirement                                                                                | Class      | Note                                                                                                                                         |
| -------------------------------------------------------------------------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Install from catalog through the gate, verified                                                    | NATIVE     | PX-11 preflight + PX-13 verification, exercised as-is.                                                                                       |
| Full page family per brief (home/services/detail/about/contact; menu/visit/journal; gallery/about) | NATIVE     | Present from the kit definitions; asserted per declared slug/name.                                                                           |
| Working lead/inquiry form, site-scoped                                                             | NATIVE     | `loadPublicForm` resolves for the owning site, null for any other.                                                                           |
| Owner-visible lead (contact + task)                                                                | NATIVE     | PX-09 machinery, re-proven inside F01/F02.                                                                                                   |
| F02 request-not-booking honesty                                                                    | NATIVE     | By construction of the declared action set; asserted, not assumed.                                                                           |
| Filterable portfolio (F03)                                                                         | CONFIGURED | The kit ships the gallery template on the PX-08 query machinery; filtering _behavior_ in a browser is a CE-02 capture leg — NOT TESTED here. |
| Discoverability basics (F01)                                                                       | NOT TESTED | DISC-05's rendered-output audit is the standing evidence vehicle; not re-run in this packet.                                                 |
| Reduced-motion alternative (F03)                                                                   | NOT TESTED | CE-02 capture leg (needs real browsers on the assembled fixture).                                                                            |
| Timed tasks T1–T6, either side                                                                     | NOT RUN    | Definitions frozen (FIXTURES.md); competitor side is an owner leg, and an untimed one-sided run is not a benchmark.                          |

**Workarounds / code assists during the builds: none.** Every fixture
was produced by the same preflight → install → verify path a customer
site gets; no fixture-specific code, content edits, or manual records
were introduced. (One test-harness fix in-lane: the value builder for
form submissions learned `date`/`datetime`/`time` field types — a
test-only change, recorded here so the run history stays honest.)

## What this packet does not claim

- No competitor comparison of any kind (owner leg outstanding).
- No browser/visual claim — captures and blind scoring are CE-02,
  which now has its fixtures and its protocol (PREPARED) and still
  needs human reviewers.
- No timing claim — installs ran inside a test harness on a shared
  rig; CE-00's fairness rules require provisioned equivalent starts
  for any number that would be quoted.
