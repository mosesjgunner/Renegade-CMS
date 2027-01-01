# CARP-06 browser proof kit

Proves the production CARP-06 export path in a real browser:
spec qualification → CARP-01 decision → timeline executor (WebCodecs
AVC + AAC, in-repo MP4 muxer) → OPFS work journal → intake client
against an in-page stub of the CARP-04 contract. The runner then
verifies the exported MP4 with ffprobe when available.

Not covered here (and the receipt must keep saying so): server-side
verified finalize against the real app (needs the app + database),
real media files through `VideoElementFrameProvider`, and the
Studio workspace panel (a separate slice).

## Build the bundle

```sh
npx esbuild tests/carp/proofs/carp06/proof-main.ts --bundle --format=iife --outfile=tests/carp/proofs/carp06/proof-main.js
```

## Run

```sh
node tests/carp/proofs/carp06/run.mjs --out receipt.json
```

Exit codes: 0 = all checks true · 2 = failed checks · 3 = BLOCKED
(no usable browser runtime — a valid outcome, never a pass).
