# RC4-15 — Outside Operator Pilot

## Status: NOT RUN

**Blocker:** no outside operators have been recruited. The pilot
requires people who operate (or want to operate) a site or
publication, have never seen Renegade before, and are not the
project owner and not project contributors. The owner's first-ten
cohort — the natural recruiting pool — is a post-1.0 motion, and no
recruitment, scheduling, or session has taken place as of RC4-15.

No part of this pilot has been simulated. No project member has
role-played an operator, and no session outcome is inferred from
the automated journeys: the RC4-15 composite journeys prove the
software executes the flows; this pilot exists to prove a stranger
can operate it unaided. Those are different claims, and RC4-15
records only the first.

This document is the complete instrument, prepared so the pilot can
run the moment operators exist. It is carried to RC4-16's exit
audit as an open item.

## What the pilot must prove

An outside operator, given only the product and its own
documentation, can:

1. Install Renegade and complete first-run setup.
2. Publish a piece of content with media.
3. Moderate their own community.
4. Sell and deliver one item.
5. Take a backup, and — with the operator documentation only —
   restore it.
6. Explain, in their own words, where their content, members, and
   money records live.

## Recruitment profile (for when it runs)

- 3–5 operators; each runs or intends to run a real site,
  publication, or small shop.
- No prior exposure to Renegade; no contributor relationship.
- Mixed technical confidence: at most one professional developer.
- Each operator gets a fresh install on a clean host (the standard
  install path, not a pre-seeded demo), their own domain or
  subdomain, and the public documentation only.

## Session script (90 minutes, observed, no coaching)

The observer does not help. Interventions are allowed only for
infrastructure failures outside the product (host down, network
down) and are logged as interventions.

| #   | Task (read to the operator verbatim)                                                                                 | Success signal                                                        |
| --- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 1   | "Install Renegade on this host and finish the setup until you reach the admin home."                                 | Install completes; operator can say what the claim/ownership step did |
| 2   | "Create your site and publish a short post with a photo."                                                            | Post publicly readable at its URL; photo attached                     |
| 3   | "Invite a second person (the observer's test member) to join, and moderate one of their posts."                      | Member joins; moderation decision takes effect                        |
| 4   | "Put one item up for sale and buy it as a guest."                                                                    | Exactly one paid order; buyer can retrieve the delivered item         |
| 5   | "Take a backup of your site."                                                                                        | A backup set exists and verifies                                      |
| 6   | "Your host just died. Using only the documentation, restore your site onto this second host."                        | Restored site serves the task-2 post and the task-4 order             |
| 7   | "Show me where your content, your members, and your money records live, and how you would leave Renegade with them." | Operator finds export/portability without prompting                   |

## Observation sheet (per operator, per task)

- Completed unaided / completed with documentation / failed.
- Time on task; number of wrong turns; exact point of any stall.
- Verbatim quotes at stalls (the wording the product showed them).
- Any point the operator believed something false about the state
  of their site (the honesty failures matter most).
- Observer interventions, if any, with reasons.

## Exit interview (15 minutes)

1. What do you believe Renegade did with your data?
2. What would you still not trust it with?
3. What was the single most confusing moment?
4. Would you move a real publication to this? What would have to
   change first?

## Evidence the pilot must produce when it runs

- One completed observation sheet per operator.
- The install/backup/restore artifacts each operator produced
  (backup set identifiers, restore verification output).
- A defect list, each entry tied to an observation-sheet stall —
  product defects go to the red-gate triage, wording defects to
  the UX program (V1-UX-01 consumes this pilot's output).
- A verdict per task across operators: proven (≥⅔ unaided) /
  partial / failed, with the sheets as the receipt.

## Relationship to other programs

- V1-UX-01's human-proof legs use this same honesty rule: human
  claims need human participants or they are NOT RUN. This pilot
  is the operator-side instrument; the UX program's usability
  legs are the reader/member-side counterpart.
- RC4-16's exit audit must carry this pilot as NOT RUN with this
  blocker named, or record its results if it has run by then.
