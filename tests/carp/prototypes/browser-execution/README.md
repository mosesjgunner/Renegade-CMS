# CARP-05A — browser execution prototype (isolated spike)

A reproducible harness that qualifies the browser capabilities
CARP's client-first execution depends on. It is a prototype:
nothing in the application imports it, it touches no production
module, manifest, lockfile or schema, and its result is evidence
for `docs/carp/evidence/CARP-05A/RESULT.md`, not a product claim.

## What it does

Served over `http://127.0.0.1` (a secure context), `index.html` +
`main.js` + `worker.js`:

1. Record the environment (secure context, UA, WebCodecs /
   Worker / OPFS presence, coarse hardware hints).
2. Probe configs: H.264 High 720p30 encode (`avc1.640028`,
   `format: 'avc'`), H.264 decode, AAC-LC 48 kHz encode — plus
   one deliberately absurd config that must be refused.
3. Run a bounded Worker encode of 90 synthetic 720p frames with
   queue high-water sampling and close-every-frame accounting.
4. Decode the encoder's own chunks back (round-trip count).
5. Run a second encode and cancel it mid-flight; the worker must
   honour the cancel and report its partial accounting.
6. Write the encoded bytes to OPFS, read them back byte-equal,
   and record `storage.estimate()`.

The result JSON lands on `window.__CARP05A__` and in the page.

## Running it

- By hand: serve this directory (`npx serve .` or any static
  server) and open it in the browser under test.
- Headless: `node run.mjs [--out receipt.json]` — needs
  Playwright installed where Node can resolve it, and a
  Chromium it can launch. Exit 0 = no failures; 2 = failures
  recorded in the receipt; **3 = BLOCKED** (no usable browser
  runtime in this environment — a valid spike outcome; the
  exact blocker is printed).

## What it does not prove

Hardware encode presence or speed on any real device, Safari /
Firefox behaviour, muxing (chunk round-trip only — the demux/
mux candidate evaluation lives in the CARP-05A receipt), long
timelines, or anything about production integration. Those are
CARP-05B/06 gates.
