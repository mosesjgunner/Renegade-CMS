# CARP-03 engine qualification — the pinned FFmpeg 7.0.2 pair is broken; replaced with a qualified 7.1.5 pair

**Date:** 2026-12-30 · **Base:** main `ede02318` · **Branch:** `carp-03-engine`

## Finding (from the repro report, independently re-verified here)

The shipped, checksum-verified FFmpeg/ffprobe 7.0.2 static pair
(`scripts/ffmpeg-bundle.json`, linux-x64; tarball `abda8d77…`, ffmpeg
`e7e7fb30…`, ffprobe `4f231a19…`) produces playable MPEG-TS/HLS and then
**both binaries segfault (exit 139) reading their own TS/HLS output back**.
This is the root cause of the nine CARP-03 failures in PR #450's CI run 52826276988. CARP-03's local verification had passed because this box's
system engine is FFmpeg 9.1 — a different engine than the shipped pin.

No HLS or frame-verification assertion was loosened or bypassed anywhere
in this pass. CARP-03 production code and its tests are unchanged.

## Step 1 — Reproduction against the shipped pin: CONFIRMED

The exact pinned pair was obtained through the repository's own installer
(`node scripts/install-bundled-ffmpeg.mjs`, unmodified manifest): download
checksum verified, installed binaries hash to exactly the manifest pins,
reported version `7.0.2-static`. The report's minimal reproduction was then
run verbatim in a disposable directory:

| Probe (pinned 7.0.2)                         | Result                     |
| -------------------------------------------- | -------------------------- |
| ffprobe packet flags on `segment-000.ts`     | **exit 139**               |
| ffmpeg framemd5 through `stream.m3u8` (HLS)  | **exit 139**               |
| ffmpeg framemd5 on `segment-000.ts` directly | **exit 139**               |
| ffprobe on the source MP4 (control)          | exit 0, h264/240 frames    |
| system ffprobe 9.1 on the same TS (control)  | exit 0, first packet `K__` |

Verdict: the pinned decoder fails on TS/HLS, exactly as reported.

## Step 2 — Consumer map for the pin

Every place the bundle manifest/version flows through, and what this pass
changed there:

| Consumer                                   | Role                                                                                       | Change                                                                            |
| ------------------------------------------ | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `scripts/ffmpeg-bundle.json`               | The pin: version, per-platform URL + archive SHA-256 + per-binary SHA-256, license, source | **New engine pinned (below)**                                                     |
| `scripts/install-bundled-ffmpeg.mjs`       | Installer used by `install.sh`, the Dockerfile image, and CI                               | Version-format + license-name + extraction fixes (below)                          |
| `install.sh`                               | Host install runs the installer into `vendor/ffmpeg/`                                      | No change needed (version-agnostic)                                               |
| `Dockerfile`                               | Copies installer + manifest into the image; `vendor/ffmpeg` is mounted at runtime          | No change needed                                                                  |
| `.github/workflows/ci.yml`                 | Runs the installer, sets `FFMPEG_PATH`/`FFPROBE_PATH` to `vendor/ffmpeg` for every test    | No change needed                                                                  |
| `src/modules/media/ffmpeg.ts`              | Runtime resolution: bundled `vendor/ffmpeg` → `FFMPEG_PATH`/`FFPROBE_PATH` → PATH          | No change needed (version-agnostic)                                               |
| `tests/unit/ffmpeg-bundle-install.test.ts` | Installer fixture suite (fake binaries + local HTTP fixture)                               | Fixtures updated to the new engine's reported version string and license filename |
| `tests/installer/install-sh.test.sh`       | install.sh harness stub                                                                    | Stub version string updated (inert; presence check is exit-code only)             |
| `THIRD_PARTY_NOTICES`                      | Legal notice for the bundled engine                                                        | Version, source, and license-file name updated                                    |

Historical evidence documents that mention 7.0.2 (RC4/V1/CARP-03 records)
are records of what ran at the time and are deliberately left untouched.

## Step 3 — Replacement candidate: BtbN FFmpeg-Builds, release/7.1 branch, GPL

**Why not a newer johnvansickle build:** johnvansickle's release channel
still ships the exact broken 7.0.2 tarball (downloaded and verified during
this pass: the `ffmpeg-release-amd64-static.tar.xz` served today hashes to
the same `abda8d77…`), publishes no versioned 7.1.x release tarball
(versioned URLs return soft-404 pages), and its only other channel is
rolling git-master snapshots — not a pinnable release. The manifest's
recorded source family therefore has no obtainable known-good 7.1.x pair.

**Chosen:** BtbN FFmpeg-Builds (the widely used redistributable static
builds of FFmpeg), asset pair from the immutable dated autobuild tag
`autobuild-2026-07-31-14-10`, built from FFmpeg's `release/7.1` branch at
`n7.1.5-12-g1fdbca85aa` (FFmpeg 7.1.5 plus 12 release-branch commits).
This is the same 7.1 branch whose Debian build (7.1.6) the repro report
proved good against these artifacts. The GPL variant is pinned (the
previous bundle was likewise a GPL-3.0 build); the tarball's `LICENSE.txt`
is the GPL-3.0 text, verified by reading it. Both binaries are statically
linked (`ldd`: no dynamic dependencies beyond the vDSO) and expose the
filters the installer requires (`loudnorm`, `subtitles`).

The previous x64 pattern mirrored the tarball in this repo's own GitHub
releases. The new URLs point at BtbN's release assets directly (dated,
immutable tags — the same pattern the manifest's arm64 entry already used
with its upstream URL). If the owner prefers the mirror pattern, both
tarballs can be re-hosted under a repo release tag without changing any
digest below.

### New pins (all SHA-256, computed from the actual downloads)

linux-x64 — `ffmpeg-n7.1.5-12-g1fdbca85aa-linux64-gpl-7.1.tar.xz`
(119,007,364 bytes; downloaded twice, identical digest both times)

- archive: `c1e6caf48923dd8e6bc5e54d51ba70c321175b8162ae9c414c392990e72f0e79`
- ffmpeg: `be59d8a5989ce0593343c0a8e3c36dd02ce523ecdc4b9ebc04437b2aa9ad2fe6`
- ffprobe: `716620defe0abbfead89c7c3895cbdebc7a530dd4646f9967c5234abc7cccbad`

linux-arm64 — `ffmpeg-n7.1.5-12-g1fdbca85aa-linuxarm64-gpl-7.1.tar.xz`
(101,894,512 bytes; same autobuild tag — the same version IS available
for arm64, so both platforms move together)

- archive: `a9a50c5782ef5e45306d58d1a9a819015b472d8da30ab6a77f15f571c861a71b`
- ffmpeg: `bb9fc28af6a4f0ed2d885cac9c5fc66d2a75dc46435679f3cbaf52a696b6af5f`
- ffprobe: `fea90168903d1dd1e381259ad1f2fcf8fda9c81b107f1373bda79326af7e9970`

Reported version (both binaries, both platforms' builds):
`n7.1.5-12-g1fdbca85aa-20260731`. Manifest `version` is the release
number `7.1.5`; `source` is `https://github.com/BtbN/FFmpeg-Builds`;
`license` remains `GPL-3.0`.

### Installer changes (minimal, each forced by the new engine's shape)

1. **Version acceptance.** BtbN binaries report the FFmpeg git-describe
   form `n7.1.5-…`. `isPinnedVersion` now also accepts the `n<pinned>-…`
   form alongside the existing exact / `<pinned>-…` / `<pinned>_…` forms.
   The SHA-256 layers (archive + per-binary) remain the exact gate.
2. **License filename.** BtbN ships the GPL text as `LICENSE.txt`, not
   `GPLv3.txt`. The installer now looks for both and still preserves the
   text as `vendor/ffmpeg/GPLv3.txt`, so the installed layout is unchanged.
3. **Extraction split.** GNU tar exits non-zero when _any_ extraction
   pattern matches nothing, so the single combined extract silently fell
   back to a full unpack whenever one license name was absent (for the
   BtbN tarball: ~700 MB of binaries/docs/presets through the temp dir).
   The binaries and the license are now extracted in two calls; the
   license call's failure is tolerated (a tarball with neither name is
   noted at activation, as before). The full-extract fallback for layout
   surprises is unchanged.

## Step 4 — Proof with the shipped (new pinned) binaries

The manifest was updated first, then the **unmodified product install
path** was run: `node scripts/install-bundled-ffmpeg.mjs` downloaded the
BtbN tarball from the manifest URL, verified the archive checksum,
verified both per-binary pins, passed the behavior check (version +
required filters), preserved the license, and activated the pair into
`vendor/ffmpeg/`. A second run took the fast path: "Audio engine already
installed (ffmpeg 7.1.5)". The runtime resolver was probed directly and
reports, for both binaries: source `bundled`, path
`vendor/ffmpeg/{ffmpeg,ffprobe}`, version
`n7.1.5-12-g1fdbca85aa-20260731` — the suites below ran against the
shipped engine, not the system 9.1.

**(a) Minimal reproduction, new pair:** ffprobe on the TS segment exits 0
(first packet `K__`); ffmpeg framemd5 through the HLS playlist exits 0;
**240 frames decoded, all 240 frame hashes equal to the source MP4's**.

**(b) The real CARP-03 suite** (resolver confirmed on the bundled pair):

- `tests/integration/carp03-streamcopy.integration.test.ts` — **12/12 PASS**
  (this is the suite whose nine failures in PR #450's CI run 52826276988
  this qualification answers; no assertion was changed).
- `tests/unit/carp03-video-delivery.test.ts` — **16/16 PASS**.

**Neighboring media integration** against the same pinned pair (after the
canonical local prep: fresh migrations + fixture seed on the acceptance
database):

- `tests/integration/med-01-upload-sessions.integration.test.ts` — PASS.
- `tests/integration/video-project-store.integration.test.ts` — PASS.

## Step 5 — Gauntlet for the touched files

- `tests/unit/ffmpeg-bundle-install.test.ts` — **10/10 PASS** (fixtures now
  report the new engine's real version string and ship `LICENSE.txt`;
  expectations assert the installer's real output line for that string).
- **Full unit suite — 665 files / 6,109 tests, ALL PASS**, run with the
  pinned pair installed in `vendor/ffmpeg` (the CI configuration).
- Format: prettier check passes on every touched file (the manifest was
  prettier-normalized; key order only). Lint: eslint clean on the touched
  script/test. Typecheck: PASS (`--max-old-space-size=6144`).
- `tests/installer/install-sh.test.sh` — ALL PASS.
- No schema changes; migrations not applicable.

## Honest gaps

- **arm64 is pinned by digest, not by execution.** The arm64 pair comes
  from the same BtbN autobuild and its archive + binary digests were
  computed from the real download, but the binaries cannot run on this
  x64 box, so no arm64 behavior proof exists here — the same posture as
  the previous arm64 pin (hash-pinned, CI on arm64 hardware would be the
  first execution).
- **The pinned build is a branch build, not the bare release tag.** The
  asset is FFmpeg 7.1.5 + 12 commits from `release/7.1` (upstream's own
  stable-branch fixes). The manifest's asset name carries the full
  describe string, so this is visible, not hidden.
- **The three queue failures from the same CI run are not addressed
  here** (MED-03 variant enqueue, native app staff upload, RC3-18
  recovery replacement) — per the repro report they belong to PR #451's
  CARP-02 dedupe repair; this pass deliberately does not duplicate it.
- **Full integration suite and production build not run locally** — the
  CARP-03 suite and the media files above ran; the full release
  verification remains CI's job on the PR.
- Local DB-backed runs required provisioning this box's PostgreSQL
  (the `renegade` role and acceptance database did not exist after a VM
  replacement); that is environment setup, not a product change.
