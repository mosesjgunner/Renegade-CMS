# SITE-04 CE-01 — Fixture briefs and matched-task definitions

**Frozen by:** CE-00 §5 (fixture set + fairness rules). This file is the
apparatus: the briefs, the matched tasks, and the classification rules
the runs are judged by. The Renegade-side builds ran in the completion
sweep (2026-12-12) — see RESULT.md in this folder. **Competitor-side
builds are an OWNER LEG** (trial accounts + spend; CE-00 §6 item 1) and
remain NOT RUN; nothing here is a parity claim.

## Common rules (all fixtures)

One bounded design brief + one common content/asset kit per fixture
(the starter's own shipped content is the kit — original assets only,
no competitor material). Captures at 320/375/768/1024/1280/1440 +
200% zoom/reflow + reduced motion belong to CE-02 and run on these
fixtures once built. 404/search/loading/empty/error/disabled-module
states are part of each fixture's surface. Provisioning time is
recorded separately from active editing time in any timed run.
Feature classification per requirement: **NATIVE / CONFIGURED
CANONICAL INTEGRATION / MANUAL WORKAROUND / CODE REQUIRED /
UNSUPPORTED / NOT TESTED**; CODE REQUIRED and UNSUPPORTED are blockers
on mandatory no-code tasks; critical capabilities are reported
separately from totals.

## F01 — Local home-service business (mandatory)

- **Brief:** home, services list, service detail, about, contact;
  mobile nav; a quote request that is saved and owner-visible; basic
  discoverability.
- **Renegade vehicle:** PX-13 `local-services` kit (Hartwell Home
  Repair), installed through the PX-11 gate.
- **Matched tasks:** T1 (fast start — the install + publish leg) and
  T5-lite (the recorded-lead leg in place of a store).
- **Mandatory legs:** install verifies; every declared page/layout
  present; primary nav resolves; quote form resolves for its own site
  only; a submission lands as contact (status lead) + open follow-up
  task.

## F02 — Premium restaurant / appointment business (mandatory)

- **Brief:** rich media, menu presentation, location/hours, an honest
  inquiry flow, provider-off state, and **no false confirmed booking**.
- **Renegade vehicle:** PX-13 `restaurant-cafe` kit (Marigold Table).
- **Matched tasks:** T1 + T2 (polished defaults — restyle leg runs
  when a comparator exists; Renegade-side restyle machinery is the
  theme-token system, exercised by PX-02/PERF-09 evidence, not here).
- **Mandatory legs:** as F01, plus the honesty leg — the reservation
  surface's declared intake actions are only `create-contact` /
  `create-task`, a submission records a request (contact + "confirm
  with the guest" task), and no booking-like record exists anywhere.

## F03 — Creative agency / portfolio (mandatory)

- **Brief:** differentiated hero, image treatments, filterable/grouped
  portfolio, case studies, reduced-motion alternative.
- **Renegade vehicle:** PX-13 `creator-portfolio` kit (June Calloway
  Studio).
- **Matched tasks:** T6-lite (filterable portfolio leg) + T4
  (creative landing; reduced-motion alternative is a CE-02 capture
  leg, not an install leg).
- **Mandatory legs:** as F01 (gallery template + declared portfolio
  content present; commission form resolves).

## F04–F06 (required when marketed ready — definitions only here)

- **F04 publication/podcast creator:** `podcast-media` kit; listing/
  detail, search, playback, metadata, opt-in, long/empty states.
- **F05 store-enabled business:** `retail-storefront` kit; canonical
  product listing/detail, price/availability readback, sandbox
  checkout if advertised, failure/retry, no duplicate order. (The
  dots' V1-27 test-only proofs are prior art, not CE evidence.)
- **F06 WordPress migration:** synthetic fixture in
  `tests/fixtures/legacy-migration/` is the default source; CE-05
  carries the run. A real business export is an owner leg.

## Timed matched tasks (definitions frozen at PX-00)

T1 fast start · T2 polished defaults · T3 designer control · T4
creative landing · T5 small store · T6 premium theme build — full
definitions in the goal files (`site02-px00-parity-tasks-2026-12-11.md`).
All six remain **NOT RUN on both sides**; the Renegade-side fixture
builds in this packet are the untimed capability half of T1/T5-lite/
T6-lite only, and are labeled as such wherever cited.
