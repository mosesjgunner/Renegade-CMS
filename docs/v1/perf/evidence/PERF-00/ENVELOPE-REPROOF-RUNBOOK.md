# PERF-00 — #88 Memory-Envelope Re-Proof Runbook

Exact procedure to re-prove the RC2-H-06 memory envelope (Lean fits 1 GB,
Standard fits 2 GB) against the current candidate on a build-capable
environment. The PERF-00 lane rig (shared ~6 GB VM) cannot run the
production build — ten or more documented OOM kills across the RC4-07 →
RC4-14 lanes, and the RC4-14 artifact's own build legs are recorded as
out-of-rig — so on that rig the harness's build-dependent legs are
**NOT RUN** by design. This runbook is the unblock path: run it in the CI
verify environment or on the owner's lab box.

## What "proof" means here (the H-06 method, unchanged)

- Vehicle: the **production standalone artifact** (`.next/standalone`),
  never a dev server. Dev-mode RSS (PERF-00 soak: 1,109–1,515 MB) is not
  envelope evidence.
- The app runs under a hard cgroup cap (`MemoryMax`, swap off); the route
  matrix (RC4-14 bench: 9 routes × 10 warm) executes; the app-scope peak
  must stay under the cap with **zero cgroup OOM kills** and zero failed
  route runs.
- PostgreSQL runs **outside** the scope. Account for it separately
  (H-06 measured ~123 MB under the same world); the 1 GB / 2 GB figures
  are whole-box budgets: app scope + PostgreSQL + OS must fit.
- H-06 reference numbers (RC2 tree, same method): Lean @ 1 GB cap —
  app peak RSS 912 MB, settled 828 MB, fits; Standard @ 2 GB cap —
  app peak 1,164 MB, settled 1,081 MB, fits.

## Rig requirements

- ≥ 8 GB RAM free for the build (Next production build of this tree),
  Node 24 / npm 10 (see BASELINE.md manifest).
- A **normal systemd host** for the enforced proof: cgroup v2 tree
  readable at `/sys/fs/cgroup`, `systemd-run --scope` with
  `MemoryMax`/`MemoryAccounting` functional. (The PERF-00 VM sandbox is
  NOT such a host: it exposes only its own leaf cgroup, systemd reports
  `MemoryCurrent=[not set]`, and a 320 MB allocation inside a 64 MB scope
  survived — caps do not bite there. On such a rig the harness falls back
  to process-tree RSS sampling and marks `capEnforcementVerified: false`;
  that is a demand measurement, not the enforced proof.)
- PostgreSQL 16 with `pg_stat_statements` (shared_preload_libraries +
  extension), stock defaults (`max_locks_per_transaction=64`).

## Procedure

```bash
# 0. Checkout the candidate commit (PERF-00 baseline: 19a799f or its successor)
git checkout <candidate-sha>
npm ci

# 1. Production build (the step the PERF-00 rig cannot run)
NODE_OPTIONS=--max-old-space-size=6144 npm run build
# expect .next/standalone/server.js to exist

# 2. Bench database: empty DB -> full migration chain -> seed (fresh world)
#    env file follows tests/rc4-14's shape (see docs/rc4/evidence/RC4-14/):
#    DATABASE_URL, PAYLOAD_SECRET (>=32 chars), APP_URL=http://127.0.0.1:3210,
#    ALLOW_FIXTURE_SEED=true, plus the standard local sink settings.
python3 ~/workspace/with-env.py <envfile> npm run payload -- migrate
python3 ~/workspace/with-env.py <envfile> npx tsx src/scripts/seed.ts

# 3. Lean leg (floor profile: RENEGADE_MODULES unset) at the 1 GB cap
tests/perf-00/envelope-reproof.sh --profile lean --cap 1G \
  --env <envfile> --bench-db-url <DATABASE_URL from envfile> \
  --out docs/v1/perf/evidence/PERF-00/envelope-lean.json --port 3210

# 4. Standard leg (all modules) at the 2 GB cap
tests/perf-00/envelope-reproof.sh --profile standard --cap 2G \
  --env <envfile> --bench-db-url <DATABASE_URL from envfile> \
  --out docs/v1/perf/evidence/PERF-00/envelope-standard.json --port 3210

# 5. PostgreSQL accounting during a leg (separate shell, while a leg runs)
ps -o rss= -p <postgres-backend-pids>   # or: SELECT pid FROM pg_stat_activity
# record the summed RSS next to the leg result; H-06 comparator ~123 MB.
```

## Reading the result

Each leg writes a JSON verdict:

- `status: PASS` + `fits: true` — peak under cap, zero OOM kills
  (cgroup accounting) or zero failed bench runs, bench matrix complete.
- `accountingSource: "cgroup"` + `capEnforcementVerified: true` — the
  enforced proof. Anything else is a demand measurement only.
- `status: NOT_RUN` (exit code 3) — a precondition was missing; the
  `note` names it. Never edit a NOT_RUN into a pass by hand.

## CI variant

The GitHub verify workflow (`.github/workflows/verify.yml`) already
builds the candidate. The envelope legs can run as an additional job on a
systemd-capable runner after the build job, reusing the built artifact
and the workflow's seeded release-acceptance database pattern. If the
runner is container-only (no systemd), run the same artifact under
`docker run --memory=1g --memory-swap=1g` and read the container's
cgroup `memory.peak` / `memory.events` from the host — equivalent
accounting, different driver; record which driver produced the numbers.

## PERF-13 addendum — the CI variant is wired (Dec 10, 2026)

Two corrections to the section above, recorded rather than rewritten:
the verify workflow lives in `.github/workflows/ci.yml` (there is no
`verify.yml`), and the CI variant now exists as its own workflow,
`.github/workflows/envelope.yml`, so the unproven job can never gate
the release path. It is **manual dispatch only**
(Actions → "Envelope proof" → Run workflow) and has two jobs:

- **compose-live** — the first live execution of
  `compose.production.yaml`: renders the config, builds the production
  image, brings up postgres + migrate + renegade-web + renegade-worker,
  and records time-to-live and time-to-ready (`/health/live`,
  `/health/ready`) in the job summary before tearing the stack down.
- **envelope-legs** — builds the standalone artifact, prepares the
  bench world (fresh migration + fixture seed on a dedicated
  `perf13_bench` database, this runbook's step 2), and runs this
  harness per leg with the docker driver the section above prescribes:

  ```bash
  bash tests/perf-00/envelope-reproof.sh --profile lean --cap 1G \
    --driver docker --env <envfile> --bench-db-url <url> \
    --out envelope-lean.json --port 3210
  bash tests/perf-00/envelope-reproof.sh --profile standard --cap 2G \
    --driver docker --env <envfile> --bench-db-url <url> \
    --out envelope-standard.json --port 3210
  ```

  The harness gained the `--driver docker` mode in PERF-13: the staged
  artifact runs under `docker run --memory=<cap> --memory-swap=<cap>`
  in the `node:24-alpine` runtime base, and accounting reads the
  container's own cgroup `memory.peak` / `memory.events`. Verdict JSONs
  record `"driver": "docker"` and are uploaded as the
  `perf13-envelope-results` artifact. A leg whose host cannot provide
  readable container cgroup accounting reports NOT_RUN (exit 3), which
  the workflow surfaces without failing the run; a leg that runs and
  does not fit fails it. The harness's session step also no longer
  requires the rig-local `with-env.py`: where that file is absent it
  sources the env file directly (the files are KEY=value lines).

Until a dispatcher runs that workflow on a candidate, the production
legs' status is unchanged: **NOT RUN**, with this workflow as the
vehicle. Reading a CI result follows "Reading the result" above,
plus the `driver` field.

## PERF-00 status of this procedure

- Harness written and syntax-checked; **self-test PASSES on the PERF-00
  rig** (scope lifecycle + RSS sampling proven against a 192 MB hog,
  delta measured 192.7 MB twice; teardown verified — see
  `envelope-selftest.json`).
- The NOT_RUN path is exercised on the PERF-00 rig and produces the
  recorded `envelope-lean.json` NOT_RUN verdict.
- **The two production legs (Lean @ 1 GB, Standard @ 2 GB against the
  current candidate's standalone artifact) are NOT RUN.** Unblock: any
  build-capable environment above — CI job or the owner's lab box —
  running this runbook unchanged.
