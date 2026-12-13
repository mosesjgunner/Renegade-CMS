# UX2-15 — Manual assistive-technology / real-device matrix

**Status: PREPARED / NOT RUN. Every leg below is BLOCKED** on a physical
environment this program does not currently have. No leg has been
simulated, and no automated result (axe, keyboard sampling, emulated
zoom) is recorded here as a substitute — automated proxies exist in
UX-00/UX2-13 evidence and remain a separate evidence class
(protocol §10).

**Inheritance:** the checklist consolidates (a) UX-14's
`public-accessibility.md` "Unverified / manual evidence still needed"
list, (b) UX2-13 RESULT §5's escalations to this lane, and (c) UX2-14's
NOT RUN browser legs where a human on a real device is the deciding
vehicle. Where a leg is run, the record for it must name: criterion,
surface/journey, device, OS, browser, AT and version, finding, severity,
remediation and **actual retest** (pack §UX2-13 acceptance shape). No
WCAG conformance claim may be made until the applicable legs have real
records.

## Screen-reader legs (BLOCKED — no AT environment available)

| Leg   | Combination                 | Journeys to exercise                                                                                                                                                                 | Environment requirement                                                                                         | Status  |
| ----- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- | ------- |
| AT-01 | NVDA + Firefox              | T-CRE-01 publish flow; T-VIS-01 join/post; checkout (T-MER-01 part A). Record announcements for the skip target, disclosure/current page, empty-vs-unavailable cart, and form errors | Windows machine with NVDA (current version recorded) + Firefox; AT-proficient tester or AT-equipped participant | BLOCKED |
| AT-02 | VoiceOver + Safari (macOS)  | Same journey set as AT-01, plus the admin calendar/moderation surfaces sampled by UX2-13                                                                                             | macOS machine with VoiceOver + Safari                                                                           | BLOCKED |
| AT-03 | VoiceOver + Safari (iOS)    | Public journeys on a real phone: T-VIS-01, T-VIS-02, T-MER-01 part A                                                                                                                 | Physical iPhone with VoiceOver + Safari                                                                         | BLOCKED |
| AT-04 | TalkBack + Chrome (Android) | Public journeys on a real phone: T-VIS-01, T-VIS-02, T-MER-01 part A                                                                                                                 | Physical Android phone with TalkBack + Chrome                                                                   | BLOCKED |

An approved alternative AT/browser combination may substitute for a leg
only if the owner approves it in advance and the substitution is
recorded on the leg (pack §UX2-13 wording); the leg is then run, not
waived.

## Real-device / display legs (BLOCKED — no physical devices available)

| Leg   | Check                                                                                                                          | Journeys / surfaces                                                                                                             | Environment requirement                                                                                            | Status  |
| ----- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------- |
| DV-01 | Real 200% browser zoom + OS text enlargement — no loss of content or function, focus visible and unobscured                    | T-CRE-01, T-MER-01, T-VIS-01 (CT-20 shape)                                                                                      | Real desktop browser at 200% zoom and a real phone with OS text size enlarged                                      | BLOCKED |
| DV-02 | Real-device responsive pass — real touch, target spacing, short landscape, dark mode, high-contrast mode                       | Public shell + critical public journeys (UX-14 list: home, article, archive, search, community, sign-in, store, cart, checkout) | Physical iOS and Android phones (iOS Safari, Android Chrome)                                                       | BLOCKED |
| DV-03 | Mobile-throttling experience — time to first useful action under throttled network on a real device (UX2-14 U7, NOT RUN there) | T-CRE-01 first publish; T-VIS-01 discover/join                                                                                  | Real phone + controlled throttling; production or production-like build (dev-server numbers are not this evidence) | BLOCKED |
| DV-04 | Populated checkout + hosted payment handoff with AT and on device                                                              | T-MER-01 on FIX-MERCHANT (populated cart, sandbox handoff)                                                                      | Real device + one AT combination from AT-01…AT-04                                                                  | BLOCKED |

## Manual keyboard / focus legs (NOT RUN — owed on the pinned candidate)

| Leg   | Check                                                                                                                               | Why it is still open                                                                                                                                                                                   | Status                              |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------- |
| KB-01 | Modal focus return and nested-dialog behaviour on populated surfaces (calendar reschedule/drag-confirm modals, moderation confirms) | UX2-13 §4: NOT RUN — its fixture calendar held no entries, so the modals could not be triggered; the UX2-15 fixtures (FIX-CREATOR/FIX-BLOG populated states) exist partly to make this leg triggerable | NOT RUN                             |
| KB-02 | Full keyboard-only completion of the public auth + checkout journey at phone width (CT-20 / J-26 human leg)                         | UX-00 baselined automated proxies only; the human + screen-reader leg was NOT RUN there and remains so                                                                                                 | NOT RUN                             |
| KB-03 | Media controls and captions operability (published episode playback from T-CRE-03) with keyboard and AT                             | UX-14 listed real published media alternatives/caption controls as unverified; pairs with AT-01…AT-04 when those unblock                                                                               | NOT RUN (AT-dependent part BLOCKED) |

## How a leg closes

A leg's status changes only when a real record exists for it: named
environment as required above, the journeys actually exercised, findings
with severity, remediation where a blocking defect was found, and an
actual retest record. Partial coverage (e.g. one journey of three) is
recorded as partial on the leg, not rounded up. Legs that remain
BLOCKED at UX2-16 are carried into the exit audit as external blockers,
exactly as filed — they are never converted to PASS by automated
evidence.
