# Private editing copy from a longer owned source

The local worker can now render a bounded, private editing copy from a signed
longer-source receipt. This is not exposed by a route, queued by Studio, or
an original-quality export.

The existing short MOV and the new verified AVC fragment use the same
fixed 640×360 encoder, six-frame closed-IDR structure, byte budget, bitstream
checks and frame-index validator. The longer input is an internal Annex B
fragment assembled from authenticated source ranges, never a caller-supplied
file path, FFmpeg flag, or packet map. One execution lock covers the selected
range read, encode and final owned-original recheck; the output is returned
only after those checks. Scratch input and output are removed either way.

## Proof

Use a disposable loopback PostgreSQL release-acceptance database, local
media storage, fresh migrations, and the optional `VIDEO_LONG_PROXY_FIXTURE`
in `tests/video-project/edit-proxy-worker.mts`. Generate the synthetic
66-second fixture with `tests/video-project/prototypes/long-cfr-source-window.py`.

The fixture enters Media Studio through its ordinary private upload path,
creates a worker receipt, and independently decodes the rendered window
`[1919,1979)` to compare 60 visual frame IDs. It checks ten closed-IDR groups,
the actual output checksum, the same index accepted by the existing browser
scrubber, owner denial, same-length original corruption, and scratch cleanup.
The same fixture runs the short copy, route, and original-backed short export
regressions.

**Remaining:** bounded private receipt reuse and expiry, project authorization
and queue integration, mounted longer-source browser seek proof, and any
longer original-based export or remote-provider support.
