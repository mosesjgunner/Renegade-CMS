# CARP-05B browser proof

Runs the **production** CARP-05B modules in a real browser — the
proof Cosmo's VM cannot execute (no launchable Chromium there), built
for Harbor's environment, which runs real Chromium.

## What it proves (or refutes)

Bundled straight from `src/modules/creator-studio/carp/` +
`src/modules/core/compute-policy.ts`, driven end to end:

1. The capability probe against real WebCodecs configs.
2. A full `runBrowserWork` pass: the CARP-01 contract selects
   `client`, the real Worker executor encodes 90 synthetic frames
   (frames closed, queue high-water, SHA-256 output digest), and the
   receipt is journaled **unverified**.
3. The OPFS work journal persists and resumes: a second spec+decision
   journaled with no receipt is reconstructed as pending work after
   the journal is reopened from OPFS.

The SelectionContext's server-side facts (`verifiedCompatible`,
`authorized`) are supplied by the harness standing in for the server
and are labelled as such in the output — the proof exercises the
client machinery; it does not fake a server.

## Run it

```sh
# from the repo root, with dependencies installed (playwright + a
# Chromium it can launch)
node tests/carp/proofs/carp05b/run.mjs --out receipt.json
```

Exit codes: 0 = all checks true, 2 = completed with failed checks,
3 = BLOCKED (no usable browser runtime; the blocker is printed).

## Rebuild the bundles

```sh
npx esbuild tests/carp/proofs/carp05b/proof-main.ts --bundle --format=iife --outfile=tests/carp/proofs/carp05b/proof-main.js
npx esbuild tests/carp/proofs/carp05b/proof-worker-entry.ts --bundle --format=iife --outfile=tests/carp/proofs/carp05b/proof-worker.js
```

Executor contract note: `WorkerClientExecutor` reads the WebCodecs
codec string from `spec.recipe.normalized.codec`; the proof spec
supplies `avc1.640028` accordingly.
