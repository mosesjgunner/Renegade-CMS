# HARD-14 — privileged-call baseline (HC-144)

Base `6474bf8` carried **613 entries**. This lane regenerates the
baseline deliberately (`npm run check:privileged-calls --
--write-baseline`) to **616 entries**, set-compared against the
base: **zero drops**.

Additions, all from this lane's new surfaces:

- `src/modules/operations/queue-alerts.ts` — overrideAccess ×1:
  the system worker's read of the queue-sample history it assesses.
- `src/scripts/hard14-fault-suite.ts` — processEnv ×1: the suite
  reads DATABASE_URL for its preflight guard.
- `src/scripts/hard14-soak.ts` — processEnv ×7: soak configuration
  (duration, cycle, report path, database URL) — the same class as
  every other operator script in the baseline.
- Growth: `src/modules/email/outbox.ts` overrideAccess 9 → 10 —
  the HC-138 envelope wrapper splits dispatch into an enveloped
  public entry and the locked inner dispatch; the additional
  privileged call is the wrapper's own intent bookkeeping on the
  same seam, not a new surface.

**Post-merge union expectation:** HARD-13's unmerged branch
carries 610 entries over the pre-HARD-12 base of 608 (its own +2).
All three addition sets are disjoint, so the all-merged baseline
should read **618 entries** (613 + HARD-13's 2 + HARD-14's 3) with
zero drops. The baseline is a single JSON file edited by both
branches: if the merges do not compose it cleanly, regenerate on
the merged tree and set-compare against 618 before accepting.
