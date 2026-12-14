# Private longer-source snapshot admission

Internal local worker only. No queue entry, project revision, browser feature,
or longer export is enabled by this change. Existing short-copy admission,
job and export limits are unchanged.

The worker resolves the actor, site and private original through the existing
Media Studio access checks, holds the shared editing-copy execution lock, and
materializes one backing object into private scratch. The new source verifier
checks exact byte length and SHA-256, normalizes bounded FFprobe output for
silent square-pixel 720p BT.709 AVC at 30 fps (361–2,160 frames, at most 64
MiB), and derives a 256 KiB chunk map from that same verified snapshot. It
seals the source version, compact packet map and chunk hashes with a
domain-separated server-only HMAC. No source key or packet map is returned
from a route. The worker separately verifies selected local ranges against
that receipt, refuses storage or metadata mismatch, and resolves ownership
and the exact original pin again after the slow operation. A matching range
does not attest untouched bytes; longer export is not enabled.

## Reproduction

```sh
dir="$(mktemp -d)"
python3 tests/video-project/prototypes/long-cfr-source-window.py "$dir"
node --import tsx tests/video-project/long-edit-proxy-snapshot.mts \
  "$dir/66s-cfr-avc.mp4" "$dir/negative-vfr.mp4"
```

The fixture remuxes the synthetic master with explicit BT.709 metadata.
The qualified 33,062,280-byte file yielded a 126,018-byte sealed body and
required one 2,129,288-byte local read for the selected near-end window.
It decoded 60/60 expected visual IDs. Wrong source checksum, wrong receipt
key, changed source pin, altered receipt body, untagged source, unsupported
short VFR input and changed same-size backing data were all refused.
Replacing changed bytes with the original reproduced the exact fragment.

The optional `VIDEO_LONG_PROXY_FIXTURE` flag in
`tests/video-project/edit-proxy-worker.mts` uses a fresh PostgreSQL release
acceptance database and the synthetic 66-second file to exercise the real
owned-source wrappers. It re-encodes the fixture below the standard upload
limit with explicit BT.709 bitstream parameters. It checks non-owner denial, cancellation, scratch
cleanup, old short-cap behavior, and touched-source replacement.

**Next gate:** durable private receipt lifetime, owner/global work quotas,
current saved project/revision/clip and live job claim checks before and
after any slow read, then the existing 360p private copy output and mounted
exact browser seek proof. No remote provider or two-hour editing proof.
