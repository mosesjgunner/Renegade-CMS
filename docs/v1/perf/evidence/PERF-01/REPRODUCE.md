# Reproduce the PERF-01 scan and proof

Run on the pinned baseline or review candidate, using a disposable checkout. From its repo root, install locked deps with `npm ci`, then install `knip@6.54.0` into a separate tool directory with `--ignore-scripts --save-exact`. Copy `knip.report.json` to a temporary config at the repo root. Use a valid synthetic APP_URL, unreachable loopback PostgreSQL URL with placeholder user/password, and a synthetic 32+ character PAYLOAD_SECRET. Set `RENEGADE_MODULES=all` and `RENEGADE_ALLOW_UNSAFE_COLLECTION_COUNT=true` for this audit only. No credential or live database is needed for static analysis.

```sh
knip --config .knip-perf01.local.json --no-progress --reporter json
knip --config .knip-perf01.local.json --production --no-progress --reporter json
npm ls --all --json
npm explain monaco-editor
npm explain yjs
```

The configured runs exited 1 with diagnostics, not a zero-finding pass. Compare results with the default scan and validate each actual removal via tracked path/symbol search and explicit indirect roots. The preserved untouched entry points are positive controls. Never use Knip's write/fix mode for this pass.

For the change, generate types and import map on the baseline and cleanup with identical variables and compare hashes. Exercise module/profile, public discovery and fulfillment tests, then local typecheck, release ratchets and the canonical hosted workflow. Restore locally generated outputs: they are not part of this diff.
