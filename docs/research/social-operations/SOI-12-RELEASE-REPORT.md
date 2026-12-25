# SOI-12 — Release report

Date: 2026-12-25. Scope: the integrated Social Operations release
(SOI-01 through SOI-10 plus the WhatsApp slice), per charter §8
SOI-12 and the §12 gates A39–A44. Build detail and full receipts
are in the pass file, `passes/SOI-12-RELEASE.md`. This report is
the release-facing summary: what ships, gate by gate, what is
held, and the verdict.

## Verdict: CONDITIONAL GO

The stack is harness-green end to end on a migrations-built
database: the full local gauntlet passed (fresh migrations, seed,
upgrade migrations, format, lint, typecheck, regression ratchets,
5,367 unit tests, the SOI-12 integration suite 9/9 and its
neighbours 48/48). The conditions are the four honest gaps below —
none of them is a code defect found by this pass:

1. **A43 live provider smoke is blocked** on owner-supplied
   provider accounts/credentials (see gate table). Nothing is
   claimed as live-verified.
2. **The production build is GitHub CI's to judge** — it does not
   run on the build VM (memory). Browser journeys likewise rest
   on CI.
3. **Performance was measured on the build VM, not the charter's
   4 GB / 2 vCPU reference rig** (see the perf report). The
   provisional inbox target was met on the rig used.
4. **Four integration files fail in this local environment for
   reasons proven unrelated to this pass** (details in the pass
   file): two from local environment differences vs CI (an env var
   CI deliberately unsets; the distro `ffprobe` vs CI's pinned
   build), and two from pre-existing cross-suite state on a shared
   seeded database — both pass solo on unmodified main and on
   this tree against a fresh database.

## Open owner decision — plan limits (NOT settled by this release)

The charter does not settle whether the $8 taste / $14
whole-thing plan limits are enforced inside the product. This
release preserves the shipped state exactly: **the software is
ungated — no plan-limit enforcement was built, and nothing was
removed.** The build does not depend on the answer.

> **Open owner decision: Enforce the $8/$14 plan limits inside
> the product now, or keep the software unlimited and let limits
> live only in a future hosted layer?**

## Feature inventory (charter §14 states)

States: not implemented / implemented-harness / live verified /
assisted / blocked / not applicable. No surface in this release
is "live verified": no live provider proof exists yet (A43).

| Capability                                   | State               | Note                                                                                   |
| -------------------------------------------- | ------------------- | -------------------------------------------------------------------------------------- |
| Publishing (queue, calendar, receipts)       | implemented-harness | CSI/SOI-06; verified connections post live by design; handoff is the labeled fallback  |
| Unified inbox (SOI-02–05)                    | implemented-harness | DM content never in previews/search/analytics/exports                                  |
| AI reply drafts (SOI-08)                     | implemented-harness | Drafts only; a human sends                                                             |
| Listening / streams (SOI-07)                 | implemented-harness | Stale/empty/partial/error states distinct                                              |
| Analytics (SOI-09)                           | implemented-harness | Missing metric = unavailable, never zero                                               |
| Advocacy (SOI-10)                            | implemented-harness | Personal accounts only; no scraping/automation of personal profiles                    |
| WhatsApp slice                               | implemented-harness | Owner-BYO number, reply-first, utility/auth templates only                             |
| X operations                                 | implemented-harness | Reads/posts only under an owner-set hard cap; no cap = no spend                        |
| Release settings + kill switch (SOI-12, new) | implemented-harness | Per-site; covered by the SOI-12 integration suite                                      |
| Onboarding wizard (SOI-12, new)              | implemented-harness | Eight plain-words steps; completion is a record, never a gate                          |
| Capability matrix (SOI-12, new)              | implemented-harness | In-product, derived from the reference data; no live dates claimed                     |
| Ads (SOI-11)                                 | blocked             | SOI-11 is OFF by owner ruling; the workspace shows Ads as held; nothing built or faked |
| Live provider smoke (A43)                    | blocked             | Needs owner-supplied provider accounts/credentials                                     |

## Gate evidence (A39–A44)

| Gate                             | Result                                       | Evidence                                                                                                                                                                                                                                                                                                |
| -------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A39 Integrated workspace         | Pass (harness)                               | One Social Command Center; SOI-12 added the Overview landing, section navigation, and the release panel onto the existing page — no duplicate surfaces. Ads shown as held (SOI-11 off).                                                                                                                 |
| A40 Onboarding + matrix          | Pass (harness)                               | Eight-step wizard covering connections/capabilities, scopes, cost, privacy, diagnostics, provider app review, disconnect; in-product capability matrix in §14 vocabulary, live-tested dates honestly empty.                                                                                             |
| A41 Performance                  | Pass on the rig used; reference rig unproven | Inbox list p95 271.5 ms vs the provisional 500 ms target, 10 accounts / 500 conversations / 10,000 items / 50,000 observations. See `SOI-12-PERF-REPORT.md`.                                                                                                                                            |
| A42 Upgrade / rollback / disable | Pass (harness)                               | Fresh + upgrade migration gates green, zero publishing-history loss asserted by the SOI-12 suite; SOI-12 migration down/up round-trip proven on a scratch database (drops only its own table); module-disable = Lean registry golden 86/1/30; database backup/restore rehearsal matched counts exactly. |
| A43 Live smoke + runbooks        | Blocked (smoke) / Pass (documents)           | Smoke needs one owner-approved account per priority network — not available; recorded blocked, never faked. Owner runbook + incident playbook delivered with this release.                                                                                                                              |
| A44 Whole-suite regression       | Pass with disclosed environment exceptions   | Gauntlet green (see verdict); four locally failing integration files attributed with evidence in the pass file — none caused by this pass.                                                                                                                                                              |

## What this release is not

- Not a claim of full Hootsuite/enterprise equivalence. Team
  approval depth, enterprise SSO/SCIM, bulk operations and
  white-label remain roadmap items, as the charter states.
- Not live-verified on any provider. Every network row in the
  capability matrix says so.
- Not gated by plan. See the open owner decision above.
