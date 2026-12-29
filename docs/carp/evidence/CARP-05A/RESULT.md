# CARP-05A — Result: isolated browser feasibility spike

**Status: PARTIAL — harness delivered and reproducible; the
end-to-end browser run is BLOCKED in this environment (no usable
browser runtime), recorded with exact blockers below. Nothing
here is a fabricated pass.** The production CARP-05 gate is not
addressed by this spike; it requires A02/A04 and the integrated
qualification in CARP-05B.

- Lane: Agent B (Cosmo). Base: main `be94414d` (Merge PR #434,
  05G cutover). Branch: `agent-b/carp`, worktree
  `renegade-cms-agent-b-carp`. No production module, manifest,
  lockfile, schema or A-owned file was touched.
- Companions consumed: `Renegade-CARP-Research-and-Architecture.md`,
  `Renegade-CARP-Remux-Proof.py`, `Renegade-CARP-Remux-Receipt.json`
  (receipt re-read on this side: PASS, isolated synthetic
  AVC/AAC HLS streamcopy, ffmpeg 7.1.6, median copy CPU 0.1456 s
  vs encode 11.5991 s = 98.74% reduction; browser export and
  production integration explicitly not proven — that gap is
  this lane's work).

## 1. Current tree survey (what already exists at be94414d)

- **No WebCodecs usage anywhere in `src/`** — no `VideoEncoder`,
  `VideoDecoder` or `OffscreenCanvas` references. The browser
  execution seam CARP-05B must build genuinely does not exist
  yet; there is no competing implementation to reconcile.
- **IndexedDB capture journal:** `src/modules/creator-studio/capture-local.ts`.
- **OPFS journal:** `src/modules/podcast-studio/capture/journal-opfs.ts`,
  with device handling in `capture/devices-browser.ts` — the
  existing local-journal pattern 05B's work journal should
  extend, per the architecture doc's reuse-first rule.
- **Preview/capture surfaces named by the workbook exist:**
  `PictureInPicturePreview.tsx`, `VideoCheckpointWorkspace.tsx`,
  `MediaEditWorkspace.tsx` in creator-studio.
- **Pins:** `harper.js ^3.2.0` is already a dependency (CARP-10's
  floor). **No demux/mux library is present** (no mediabunny, no
  mp4box) — the candidate evaluation in §3 is therefore a real
  adoption decision for A, not a fait accompli.
- Root `AGENTS.md` carries the Next.js version warning (read
  `node_modules/next/dist/docs/` before writing Next code);
  noted for 05B onward.

## 2. The harness (delivered, isolated)

`tests/carp/prototypes/browser-execution/` — `index.html`,
`main.js`, `worker.js`, `run.mjs`, `README.md`. Served over
`http://127.0.0.1` (secure context) it: probes H.264 High 720p30
encode (`avc1.640028`, AVCC), H.264 decode and AAC-LC encode
support plus one absurd config that must be refused; runs a
bounded Worker encode of 90 synthetic 720p frames with queue
high-water sampling and close-every-frame accounting; decodes
the encoder's own chunks back; runs a cancelled encode
(cleanup path); and writes the encoded bytes through OPFS with
a byte-equal read-back and a storage estimate. `run.mjs` drives
it headlessly under Playwright and exits 3 with the exact
blocker when no browser runtime is usable.

## 3. Runs attempted in this environment — all BLOCKED, honestly

Environment: Linux VM, 1.5 vCPU / ~6 GB, Node v24.22.1. Three
attempts, three distinct blockers, none of them a product
result:

1. `node run.mjs` in the worktree → **BLOCKED, exit 3**:
   Playwright is not installed in this fresh worktree (installing
   it into the shared tree is A's lockfile territory, not a
   spike action).
2. Same runner with Playwright resolved from an existing
   installed tree, launching its bundled Chromium → **BLOCKED**:
   the Playwright Chromium executable does not exist on this VM
   and cannot be downloaded (the standing VM limitation recorded
   throughout EXTENSION-PRO).
3. Same runner pointed at the system browser
   (`/opt/meta-chromium/chrome`, "Muse Browser 158.0.8127.123"),
   and a direct headless launch → **BLOCKED**: the browser
   refuses to start outside its managed context —
   `Hatch WebGL domain policy is required for browser startup`.

**Consequence:** WebCodecs support, hardware/software encode
behaviour, queue/latency measurements and OPFS quota behaviour
are **unverified on any real browser** as of this receipt. The
harness is ready to produce them on the first environment with
a launchable Chromium (dev machine or browser-capable CI) —
`node run.mjs --out receipt.json` is the whole procedure.

## 4. Candidate evaluation — Mediabunny (demux/mux)

From the npm registry (2026-12-29): **mediabunny 1.66.8**,
license **MPL-2.0**, unpacked size ~12.0 MB (the library is
tree-shakeable; the shipped editor-bundle cost must be measured
at adoption, not inferred from the tarball), runtime
dependencies: none (only `@types/*` type packages), last
published 2026-12-15 — actively maintained. Fit against the
architecture doc's requirements: MP4 input/output, exact
timing, streaming writes to OPFS sinks, no WASM, no CDN.

- **License:** MPL-2.0 is file-level copyleft; Renegade is
  AGPL-3.0. The combination needs A's SBOM/licensing pass at
  adoption (the architecture doc already flags exactly this
  review). No blocker known; not B's call to close.
- **Security:** pure TypeScript, no native code, no network
  surface of its own; the risk surface is parser robustness on
  hostile media files — the same class the server already
  treats as hostile input. Pin the exact version; no floating
  range.
- **Recommendation to A:** adopt mediabunny as the pinned
  demux/mux candidate for 05B, subject to (a) the license/SBOM
  pass, (b) a bundle-size measurement on the editor-only bundle,
  and (c) the harness in §2 extended with a mux step once a
  browser runtime exists. The narrow-existing-code alternative
  stays viable for the short H.264/AAC path if any of (a)–(c)
  fails; writing a general MP4 muxer in-lane is not recommended.

## 5. Dependency / API requirements to Agent A (before CARP-01 freezes)

1. **Dependency adoption (A-owned lockfile):** mediabunny pinned
   (candidate 1.66.8) for the browser lane, editor-bundle only;
   Playwright (or equivalent) available to the B lane's test
   environment so browser receipts can be produced in CI rather
   than only on dev machines.
2. **The frozen contract (CARP-01) needs, from the browser side:**
   the WorkSpec/ExecutionDecision/Receipt shapes from the
   architecture doc §4 unchanged in spirit — in particular
   `producer: 'client'` receipts with `verification` levels that
   never claim `reference-verified` for client output, and
   reason codes for refusal/deferral that the browser seam can
   surface verbatim.
3. **No new service, no global cross-origin isolation, no
   public-bundle change** — the browser seam must stay
   editor-only and lazy-loaded; the harness's bundle is zero
   until 05B integrates behind the existing editor entry points.
4. **A browser-capable qualification environment is a program
   dependency,** not a B-lane nicety: every B gate from 05B on
   requires real browser receipts. If none exists by 05B, B's
   gates will keep landing as PARTIAL with this same blocker.

## 6. Rollback

The spike is two new directories on a lane branch
(`tests/carp/prototypes/browser-execution/`,
`docs/carp/evidence/CARP-05A/`). Rollback = delete them; nothing
else references them.
