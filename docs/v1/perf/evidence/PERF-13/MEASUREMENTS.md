# PERF-13 — build / install measurements and artifact audit

Base: fresh main `6474bf8`. Rig: the shared ~6 GB VM (~1.5 shared
CPUs), Node 24 / npm 10, PostgreSQL 16 stock defaults. Method notes
apply to every figure: wall times are single runs on a shared,
throttled rig with a warm npm cache — they are order-of-magnitude
developer-efficiency evidence, not release numbers. Byte counts are
exact (`du -sb`) on the trees named. Development-time figures are
reported independently from runtime figures, per the plan.

## Measured here

| Measurement                                                                  | Result                                                                     | Method                                                                                                         |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Clean install (`npm ci`, full dev tree)                                      | exit 0, wall 40 s                                                          | Timed in the lane tree from no `node_modules`                                                                  |
| Full dev `node_modules`                                                      | 1,070,941,968 bytes                                                        | `du -sb` after the clean install                                                                               |
| Production install (`npm ci --omit=dev --omit=peer`)                         | exit 0, wall 34 s                                                          | Dockerfile `production-dependencies` stage replicated in a scratch dir                                         |
| Production tree before prune                                                 | 972,368,506 bytes                                                          | `du -sb`                                                                                                       |
| Pruned by the Dockerfile (typescript + Playwright trees npm installs anyway) | 42,167,651 bytes                                                           | Per-tree `du -sb`: typescript 23,622,869; playwright-core 13,442,086; playwright 5,074,152; @playwright 28,544 |
| **Production `node_modules` as shipped in the image**                        | **930,200,855 bytes**                                                      | `du -sb` after applying the Dockerfile's exact `rm -rf` prune                                                  |
| Typecheck (`npm run typecheck`)                                              | PASS, wall 83 s                                                            | `NODE_OPTIONS=--max-old-space-size=4096`, timed                                                                |
| Unit suite (`npm test`)                                                      | PASS — see RESULT.md                                                       | Timed full run recorded in `metrics.json`                                                                      |
| Runner-copied source trees                                                   | src 19,593,282 B; public 1,502,821 B; docker 5,771 B; theme-packages 753 B | `du -sb` on the base tree                                                                                      |
| Tracked tree                                                                 | 7,574 files; `docs/` working tree 804 MB (evidence bulk)                   | `git ls-files`, `du -sh`                                                                                       |

Production-tree top consumers (all runtime features, none dev
tooling): `@next` 199,370,047 B; `next` 192,489,756 B; `monaco-editor`
103,494,032 B (the admin editor); `harper.js` 95,809,831 B (the grammar
engine); `@img` 47,773,714 B (sharp binaries); `hls.js` 33,053,419 B;
`@payloadcms` 29,166,785 B; `drizzle-kit` 18,919,547 B (rides with
`@payloadcms/db-postgres`; the migration CLI needs it).

**Reading the 930 MB honestly:** the runner image carries this
production tree _plus_ the standalone tree (which contains its own
traced dependency subset) _plus_ `src/`. The full production tree is
in the image by design — the worker and the Payload migration CLI run
from source under `tsx` (see the Dockerfile's own comment) — so the
OCI image is necessarily far above the 300 MB figure. That budget
applies to the **standalone artifact directory**, not the image (the
plan's budget table: "report Docker image separately"), and the
standalone bytes are NOT RUN here (below). No budget verdict is
claimed either way; PERF-15 judges the frozen candidate.

## Artifact-content audit (static, line-cited)

- `Dockerfile` runner stage copies exactly: the standalone tree,
  `.next/static` and `public` into it, the production `node_modules`,
  `package.json`/`package-lock.json`, `build-provenance.json`,
  `next.config.ts`/`tsconfig.json`, `src/`, two ffmpeg-bundle scripts,
  `docker/`, `theme-packages/`, and the rebuilt esbuild binary. No
  `docs/`, `tests/` or `fixtures/` COPY exists in any stage's output
  path; the builder's `COPY . .` is bounded by `.dockerignore`
  (`.git`, `docs`, `node_modules`, `.next`, media, env files, logs).
- `scripts/build.mjs` prunes `docs`, `tests`, `fixtures` from the
  standalone tree at packaging time (RC3-04 lineage: at the RC2
  baseline, `docs/` alone was 826,230,127 of the standalone's
  1,117,797,606 bytes) and emits `build-provenance.json`, the SBOM and
  `artifact-manifest.json` with a tree SHA-256.
- No `*.test.*` / `*.spec.*` files exist under `src/` — the runner's
  wholesale `COPY src` ships no unit tests. No Markdown ships under
  `src/`; its large JSON files are migration snapshots, which are
  runtime-required. Every tracked file over 10 MB is a
  `docs/rc/evidence/*.zip` — outside the build context and pruned from
  the artifact.
- The esbuild executable shipped in the image is rebuilt from a
  checksum-pinned upstream tarball with a patched Go toolchain, with
  build info retained (`esbuild-build.txt`).
- These contracts are pinned by `tests/unit/perf13-packaging-posture.test.ts`
  (12 tests: Dockerfile, `.dockerignore`, `build.mjs`,
  `compose.production.yaml`, the envelope workflow).

## NOT RUN here (with the vehicle that proves them)

- Cold/warm production build wall time and build peak memory;
  standalone artifact bytes; OCI image size and layer census;
  startup/readiness time of the built image — NOT RUN: the production
  build OOMs on this rig (PERF-00's recorded finding) and there is no
  Docker. Vehicle: the `envelope.yml` workflow PERF-13 ships
  (compose-live job builds the image and times readiness;
  envelope-legs builds the standalone artifact), and PERF-15's
  frozen-candidate audit.
- `docker compose config` / `up` — NOT RUN (no Docker). The compose
  file is proven here by YAML parse + posture tests; its first live
  execution is the compose-live job's whole purpose.
