# PERF-13 — Build, Docker, installation and developer efficiency — RESULT

Base: fresh main `6474bf8` (fetched for this lane; tip = merge of
#271, HARD-12). Branch `v1-perf-13-build-install`. One local commit,
parked unpushed. PERF budgets were RATIFIED by the owner on Dec 10,
2026: the promises and zero-tolerance rows are law; exact numeric
values lock at the frozen 1.0 candidate. This lane claims no budget
PASS — PERF-15 is the gate.

## Scope

Adopted PERF master plan §PERF-13 (measure clean install / build /
artifact / image; extend the RC3 packaging exclusions; preserve
migrations, themes, worker entry points, native binaries, licenses,
SBOM and provenance; validate fresh installation, upgrade, recovery
and operational smoke; report development-time gains independently
from runtime gains) plus PERF-12's two filings to this pass: **the
first live compose execution of the PERF-12 memory envelope** and
**the envelope legs' CI-job variant** (PERF-00 runbook §CI).

Plan-vs-tree notes, verified before building:

- **There is no Docker on this rig** (`docker: command not found`),
  and the production build OOMs here (PERF-00's recorded findings).
  The live compose execution and the envelope legs therefore stay
  NOT RUN locally — this lane ships the vehicle that proves them
  where Docker exists (the CI workflow below) instead of converting
  them into claims, exactly as the brief's budget note prescribes.
- **Composition with the unmerged PERF-12 branch:** PERF-12's
  per-service compose memory limits are NOT on this base — main's
  `compose.production.yaml` carries limits only on media-worker
  (768M) and media-heavy (2G). This lane asserts main's truth only.
  When PERF-12 merges, the compose-live job exercises its envelope
  unchanged (the job runs whatever compose file the candidate
  carries), and the posture test's media-limits case is the seam to
  extend. PERF-11's branch is likewise untouched; nothing here
  depends on its code.
- Runbook drift found and corrected by addendum: the PERF-00
  runbook's CI section named `.github/workflows/verify.yml`, which
  does not exist — the verify workflow is `ci.yml`'s single job. The
  CI variant is wired as a _separate_ workflow so a defect in the
  unproven job cannot touch the release gate.
- Much of §PERF-13's packaging substance already shipped in earlier
  passes and is verified, not rebuilt: the multi-stage Dockerfile
  with its `--omit=dev --omit=peer` production stage and explicit
  toolchain prune, the checksum-pinned esbuild rebuild, `build.mjs`'s
  SBOM + provenance + artifact manifest and its packaging prune of
  `docs`/`tests`/`fixtures`, the thorough `.dockerignore`, and the
  install/upgrade legs inside `verify:release` (fresh migrations →
  seed → upgrade migrations → … → build → smoke → browser gate),
  which CI runs on every push and PR.

## Shipped

1. **The envelope CI variant — `.github/workflows/envelope.yml`**
   (new, `workflow_dispatch` only, `permissions: contents: read`):
   - _compose-live_ — PERF-12's filed first live compose execution:
     renders `compose.production.yaml`, builds the production image,
     brings up postgres + migrate + renegade-web + renegade-worker
     (the same core set `install.sh` starts), polls `/health/live`
     and `/health/ready` and records both timings in the job summary,
     dumps logs on failure, tears down with `down -v`.
   - _envelope-legs_ — builds the standalone artifact, prepares the
     bench world exactly per the PERF-00 runbook (dedicated
     `perf13_bench` database, full migration chain, fixture seed),
     and runs the PERF-00 harness per leg with the new docker driver.
     Verdict JSONs upload as the `perf13-envelope-results` artifact;
     a NOT_RUN leg (exit 3) is surfaced without failing the run, a
     leg that runs and does not fit fails it.
2. **The harness's docker driver** (`tests/perf-00/envelope-reproof.sh
--driver docker`) — the runbook §CI's prescribed equivalent
   accounting: the staged artifact runs under `docker run
--memory=<cap> --memory-swap=<cap>` in the `node:24-alpine`
   runtime base; peak/OOM accounting reads the container's own
   cgroup `memory.peak` / `memory.events` (with `State.OOMKilled` as
   a backup signal); the verdict JSON records `"driver": "docker"`.
   A host whose container cgroup is unreadable yields NOT_RUN —
   never an estimate. The systemd driver is unchanged in behavior.
   The session step also lost its rig-only dependency: where
   `~/workspace/with-env.py` is absent (CI), the harness sources the
   KEY=value env file directly.
3. **Packaging posture ratchet** — `tests/unit/perf13-packaging-posture.test.ts`
   (12 tests, all passing): the Dockerfile's production-stage prune
   and checksum pin, the runner stage's runtime-only COPY set, the
   `.dockerignore` exclusions, `build.mjs`'s prune/provenance/SBOM/
   manifest contract, the production compose posture (service set,
   healthchecks on every long-running service, fail-closed `:?`
   secrets, the two media memory limits that are main's truth), and
   the envelope workflow's manual-only wiring.
4. **Measurements and artifact audit** — `MEASUREMENTS.md` +
   `metrics.json`: clean install 40 s / production install 34 s on
   this rig; the production dependency tree as shipped in the image
   measured at **930,200,855 bytes** after the Dockerfile prune
   (972,368,506 before; the prune removes 42,167,651 bytes of
   typescript/Playwright trees npm installs anyway); typecheck 83 s;
   unit suite 462 s. The audit finds **no non-runtime leakage**: no
   docs/tests/fixtures in the image or the artifact, no test files
   under `src/`, every >10 MB tracked file an evidence zip outside
   the build context. The 930 MB is reported with its justification
   (the worker and migration CLI run from source under `tsx`, so the
   full production tree ships by design) and with the explicit
   non-claim that the 300 MB budget governs the standalone directory,
   whose bytes remain NOT RUN here.
5. **Runbook addendum** — `ENVELOPE-REPROOF-RUNBOOK.md` gains a
   PERF-13 section naming the shipped workflow, the docker driver
   and the exact leg commands; the original text is preserved.

## Gauntlet (local, this tree)

- format:check repo-wide (pinned Prettier 3.6.2): **PASS**
- lint (`eslint . --max-warnings=0`): **PASS**
- typecheck (`NODE_OPTIONS=--max-old-space-size=4096`): **PASS** (83 s)
- unit (`npm test`): **PASS — 481 files / 3,922 tests, 0 failed**
  (462 s; includes the 12 new PERF-13 posture tests)
- integration (dedicated `perf13_release_acceptance`): operations-jobs
  **PASS** (3/3). This lane touches no runtime code path; the leg
  proves the tree's operations seam on the lane's own DB.
- fresh-migration acceptance on the dedicated DB: **PASS** — 195
  migrations applied from empty.
- harness: `bash -n` clean; `--self-test` **PASS** on the modified
  harness (scope lifecycle + RSS sampling; 192 MB hog moved RSS by
  202,240,000 bytes — the PERF-00 mechanics proof, re-proven after
  the edit); NOT_RUN paths verified for both drivers (exit 3).
- privileged-call ratchet: **PASS** — baseline untouched at 613
  entries; this delivery adds no `src/` code and needs no types
  regeneration (no collection or schema changed).

## NOT RUN

- Production build, browser journeys, boot smoke — NOT RUN locally
  (rig OOM; GitHub CI's verify job is the arbiter), same as every
  prior lane on this rig.
- The live compose execution, the envelope production legs
  (Lean @ 1 GB, Standard @ 2 GB) and every Docker/OCI measurement
  (image size and layers, image startup time, standalone bytes) —
  NOT RUN: no Docker and no build on this rig. The vehicle is
  shipped, not the verdict: `.github/workflows/envelope.yml` runs
  both on manual dispatch, and PERF-15 judges the frozen candidate.
  The workflow itself is proven here only to YAML-parse and posture;
  its first dispatch is its first execution.

## Filed forward

- **PERF-14** (regression infrastructure): wire the envelope
  workflow's results into the regression record (baseline vs
  candidate comparison for install/build/artifact metrics); the
  soak and the remaining F-B12 adoption sites are already filed
  there by PERF-12. Consider a scheduled (weekly) envelope dispatch
  once the manual runs are proven — deliberately not scheduled here.
- **PERF-15** (final gate): dispatch `envelope.yml` against the
  frozen candidate and judge the legs + the standalone-artifact
  budget against the ratified promises; first live execution of
  PERF-12's full per-service envelope once that branch has merged.
- Composition note for whoever merges next: if PERF-12 lands first,
  extend the posture test's compose case to the full per-service
  limit set; if PERF-13 lands first, PERF-12's own envelope posture
  test (on its branch) already covers its caps.
