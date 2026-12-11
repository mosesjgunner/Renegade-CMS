# HARD-14 — SCOPE

Pass: V1-HARD-14, adversarial and operational regression automation
(adopted master plan §HARD-14), plus the filings earlier passes made
to HARD-14. Base: fresh GitHub main `6474bf8` (verified by own fetch;
HARD-12 / PR #271 has merged since the lane brief was written, so the
base carries HC-110..HC-117 and the 613-entry privileged-call
baseline). Branch: `v1-hard-14-regression-automation`. Control
numbering continues HARD-13's matrix: HC-131 onward. Owner decision
register items are NOT build scope — A09 branch protection remains a
written proposal (HC-123), not enacted and not assumed anywhere in
this pass.

## Plan scope (§HARD-14) and how this pass takes it

1. **Verified controls → durable focused tests** in the existing
   Vitest / integration / browser / release infrastructure, with
   targeted fault-injection scripts using isolated fixtures and
   explicit safe guards. → HC-131 (coverage matrix) + HC-132 (fault
   suite consolidation).
2. **Control-to-test coverage matrix** across cross-site isolation,
   credentials, comms, AI, migrations, import conflicts, worker
   failures, commerce idempotency, backups and upgrades, including
   feature-off and supported provider-mode cases. → HC-131. The
   matrix is machine-checked: a unit test fails if a named test file
   disappears, so the matrix cannot rot silently.
3. **Fast PR checks separated from scheduled / RC-only destructive
   and soak checks**; final release requires all mandatory receipts;
   flakes visible, no retry-until-green masking. → HC-133 (gate
   classification manifest + RC runner) + HC-135 (no-retry posture
   pinned by test).
4. **Mixed-workload soak with PERF-14** (proposed 72 h, standard
   profile, logged resource trends, scheduled backup/restore
   verification, queue backlog, errors, provider sinks). → HC-134:
   the soak harness ships in this pass and is smoke-proven locally
   over a short window; the 72 h run itself is an RC-only receipt
   and is **NOT RUN** here — recorded as an evidence gap for the
   final gate, never described as 72 h proof.
5. **Negative outcomes and no-side-effect assertions** captured;
   external credentials kept out of CI; fixture-only network policy
   enforced. → HC-131 (negative-assertion column) + HC-136 (unit
   suite network guard).

## Filings folded in

- **HARD-12 → HARD-14:** HC-110 event-envelope adoption across
  subsystems (HARD-12 adopted it in the operations sampler and
  audit-retention tasks only) → HC-137 (operations task family
  completed) + HC-138 (messaging-gate dispatch outcomes). Alert
  delivery for queue-history assessments via the messaging gate →
  HC-139.
- **HARD-13 → HARD-14:** vitest 4.x major upgrade (EX-3 trigger) →
  HC-140; minimatch 11.x major upgrade (EX-2 trigger — the advisory
  copy is `@typescript-eslint`'s minimatch@10.2.6, not the ESLint
  3.1.5 copy) → HC-141; dompurify exception review at the next
  monaco/Payload bump (EX-1 trigger) → HC-142; SBOM license
  completeness for the 2 components whose lockfile entries declare
  no license → HC-143 (identified on this tree: `busboy@1.6.0` and
  `streamsearch@1.1.0`; both ship an MIT LICENSE file in the
  published package but declare no `license` field).

## Discipline carried in

- A major upgrade that destabilizes the suite is worse than the
  exception it retires: HC-140 / HC-141 land only if the full local
  gauntlet is green on them; otherwise the exception stands, the
  attempt and blocker are documented precisely, and the item files
  forward.
- Production build and browser journeys are **NOT RUN** locally
  (this rig OOMs on production builds — the standing HARD/PERF
  pattern); CI arbitrates them on this delivery's PR.
- No security finding is published anywhere outside this repository
  work.
