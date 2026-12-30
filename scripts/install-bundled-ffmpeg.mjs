#!/usr/bin/env node
/**
 * Installs the bundled ffmpeg audio engine into <repo root>/vendor/ffmpeg/.
 *
 * The engine is a standalone static build fetched at install time — it is
 * not linked into the application. Verification is layered, and every
 * layer FAILS CLOSED (an unverified binary is never installed):
 *
 * 1. Archive checksum. The download is STREAMED to disk (never buffered
 *    whole in memory) while its SHA-256 is computed incrementally; the
 *    stream's byte count must also agree with the declared
 *    Content-Length when one is sent. Only bytes whose hash matches
 *    the pin in scripts/ffmpeg-bundle.json exactly are unpacked. A
 *    download that fails verification — or fails to arrive at all — is
 *    discarded and fetched again, up to 3 attempts total, because bytes
 *    can arrive corrupted in transit even when the pinned build is
 *    fine. Each attempt is bounded by an explicit timeout
 *    (FFMPEG_BUNDLE_DOWNLOAD_TIMEOUT_MS, default 300000) so a stalled
 *    server cannot hang an install forever.
 * 2. Per-binary checksums. The manifest pins the SHA-256 of each
 *    extracted binary (ffmpeg and ffprobe) per platform; both are
 *    verified after extraction, before anything is activated. A
 *    mismatch here means the manifest and the archive disagree — a
 *    hard failure, not retried (re-downloading cannot fix it).
 * 3. Behavior. The extracted ffmpeg must report the pinned version and
 *    expose the required filters; ffprobe must report the pinned
 *    version.
 *
 * Activation is atomic per binary: verified files are staged beside
 * the targets and renamed into place, so a crash mid-install leaves
 * either the old binary or the new one — never a torn file.
 *
 * The already-installed fast path does not trust the version string
 * alone (RC4-03 / audit A05): when per-binary pins are known, the
 * installed binaries are re-hashed and must match their pins, and both
 * binaries must report the pinned version, before the download is
 * skipped.
 *
 * Test overrides: FFMPEG_BUNDLE_URL and FFMPEG_BUNDLE_SHA256 replace
 * the pinned download URL / archive checksum for this run only, and
 * FFMPEG_BUNDLE_FFMPEG_SHA256 / FFMPEG_BUNDLE_FFPROBE_SHA256 pin the
 * extracted binaries in override runs (used by
 * tests/unit/ffmpeg-bundle-install.test.ts against a local fixture).
 * Without the per-binary overrides, an override run verifies binaries
 * by behavior only — a fixture is not the pinned build.
 *
 * Flags: --force reinstalls even when the pinned version is present;
 * --dir <path> overrides the target directory (default vendor/ffmpeg).
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

class BundleError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const fail = (code, message) => {
  throw new BundleError(code, message)
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const parseArgs = (argv) => {
  const args = { force: false, dir: null }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--force') {
      args.force = true
    } else if (arg === '--dir') {
      i += 1
      if (!argv[i])
        fail('FFMPEG_BUNDLE_USAGE', '--dir needs a path, for example --dir /tmp/ffmpeg.')
      args.dir = argv[i]
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/install-bundled-ffmpeg.mjs [--force] [--dir <path>]')
      process.exit(0)
    } else {
      fail('FFMPEG_BUNDLE_USAGE', `Unknown argument: ${arg}`)
    }
  }
  return args
}

const binaryVersion = async (binary) => {
  try {
    const { stdout, stderr } = await execFileAsync(binary, ['-version'], { timeout: 10_000 })
    const firstLine = String(stdout || stderr || '').split('\n')[0] ?? ''
    const match = firstLine.match(/version\s+([^\s]+)/)
    return match ? match[1] : null
  } catch {
    return null
  }
}

// The pinned static build reports itself with the pinned release number
// plus a build suffix: e.g. "7.0.2-static" (johnvansickle builds), or the
// FFmpeg git-describe form "n7.1.5-12-g1fdbca85aa-20260731" (BtbN builds
// of the release/7.1 branch). Both are the pinned version; the SHA-256
// pins above are what make the match exact.
const isPinnedVersion = (version, pinnedVersion) =>
  version === pinnedVersion ||
  (typeof version === 'string' &&
    (version.startsWith(`${pinnedVersion}-`) ||
      version.startsWith(`${pinnedVersion}_`) ||
      version.startsWith(`n${pinnedVersion}-`)))

const binaryFilters = async (binary) => {
  try {
    const { stdout, stderr } = await execFileAsync(binary, ['-filters'], { timeout: 10_000 })
    return String(stdout || stderr || '')
  } catch {
    return ''
  }
}

const sha256OfFile = (file) =>
  new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(file)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })

/**
 * Streams a response body to disk, computing the SHA-256 and byte
 * count as the bytes pass through — the archive is never held whole in
 * memory. Resolves { sha256, bytes }; rejects on any stream error
 * (including a body cut short in transit, which the fetch layer
 * surfaces as a stream failure).
 */
const streamToFile = async (body, file) => {
  const hash = createHash('sha256')
  let bytes = 0
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk)
      bytes += chunk.byteLength
      callback(null, chunk)
    },
  })
  await pipeline(Readable.fromWeb(body), meter, createWriteStream(file))
  return { sha256: hash.digest('hex'), bytes }
}

const findByName = async (dir, name) => {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return null
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isFile() && entry.name === name) return full
    if (entry.isDirectory()) {
      const found = await findByName(full, name)
      if (found) return found
    }
  }
  return null
}

const main = async () => {
  const args = parseArgs(process.argv.slice(2))
  const manifest = JSON.parse(
    await readFile(path.join(repoRoot, 'scripts', 'ffmpeg-bundle.json'), 'utf8'),
  )
  const pinnedVersion = String(manifest.version)
  const targetDir = args.dir ? path.resolve(args.dir) : path.join(repoRoot, 'vendor', 'ffmpeg')
  const ffmpegTarget = path.join(targetDir, 'ffmpeg')
  const ffprobeTarget = path.join(targetDir, 'ffprobe')

  const buildKey = `${process.platform}-${process.arch}`
  const pinnedBuild = manifest.builds?.[buildKey]
  const overrideMode = Boolean(process.env.FFMPEG_BUNDLE_URL || process.env.FFMPEG_BUNDLE_SHA256)
  const downloadUrl = process.env.FFMPEG_BUNDLE_URL || pinnedBuild?.url
  const expectedSha256 = (
    process.env.FFMPEG_BUNDLE_SHA256 ||
    pinnedBuild?.sha256 ||
    ''
  ).toLowerCase()
  // Per-binary pins: from the manifest for a pinned build, or from the
  // dedicated overrides in an override run. A null pin means "verify by
  // behavior only" (override fixtures are not the pinned build).
  const binaryPins = {
    ffmpeg: (
      process.env.FFMPEG_BUNDLE_FFMPEG_SHA256 ||
      (overrideMode ? '' : pinnedBuild?.binaries?.ffmpeg) ||
      ''
    ).toLowerCase(),
    ffprobe: (
      process.env.FFMPEG_BUNDLE_FFPROBE_SHA256 ||
      (overrideMode ? '' : pinnedBuild?.binaries?.ffprobe) ||
      ''
    ).toLowerCase(),
  }

  if (!args.force && existsSync(ffmpegTarget) && existsSync(ffprobeTarget)) {
    const installedFfmpeg = await binaryVersion(ffmpegTarget)
    const installedFfprobe = await binaryVersion(ffprobeTarget)
    let verified =
      isPinnedVersion(installedFfmpeg, pinnedVersion) &&
      isPinnedVersion(installedFfprobe, pinnedVersion)
    if (verified && (binaryPins.ffmpeg || binaryPins.ffprobe)) {
      // The version string alone is not proof (A05): re-hash the
      // installed binaries against their pins before skipping.
      for (const [binary, target] of [
        ['ffmpeg', ffmpegTarget],
        ['ffprobe', ffprobeTarget],
      ]) {
        if (binaryPins[binary] && (await sha256OfFile(target)).toLowerCase() !== binaryPins[binary])
          verified = false
      }
    }
    if (verified) {
      console.log(`Audio engine already installed (ffmpeg ${pinnedVersion}); nothing to do.`)
      return
    }
    console.log('The installed audio engine did not pass verification; reinstalling it.')
  }

  if (!downloadUrl || !expectedSha256) {
    fail(
      'FFMPEG_BUNDLE_UNSUPPORTED_PLATFORM',
      `No bundled audio engine is pinned for this computer (${buildKey}). ` +
        'Install ffmpeg 7 or newer another way, or set FFMPEG_PATH to an existing ffmpeg.',
    )
  }

  const timeoutOverride = Number(process.env.FFMPEG_BUNDLE_DOWNLOAD_TIMEOUT_MS)
  const downloadTimeoutMs =
    Number.isFinite(timeoutOverride) && timeoutOverride > 0 ? timeoutOverride : 300_000

  console.log(`Downloading the audio engine (ffmpeg ${pinnedVersion}) for ${buildKey}…`)
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'renegade-ffmpeg-bundle-'))
  try {
    const archivePath = path.join(tmpDir, 'ffmpeg-bundle.tar.xz')
    // Bounded re-download: an unverified download (bad bytes in transit,
    // or a download that never arrived) is discarded and fetched again.
    // The loop only exits with `verified` set after the archive at
    // archivePath — freshly streamed by that same attempt — hashes to
    // exactly the pinned checksum; nothing below this block ever runs
    // on unverified bytes.
    const MAX_DOWNLOAD_ATTEMPTS = 3
    let verified = false
    let lastFailure = null
    for (let attempt = 1; attempt <= MAX_DOWNLOAD_ATTEMPTS && !verified; attempt += 1) {
      if (attempt > 1) {
        console.log(`Downloading again (attempt ${attempt} of ${MAX_DOWNLOAD_ATTEMPTS})…`)
      }
      let downloadFailure = null
      let streamed = null
      try {
        const response = await fetch(downloadUrl, {
          signal: AbortSignal.timeout(downloadTimeoutMs),
        })
        if (!response.ok) {
          downloadFailure = {
            detail: `the server answered ${response.status}`,
            message: `Could not download the audio engine (the server answered ${response.status}).`,
          }
        } else if (!response.body) {
          downloadFailure = {
            detail: 'the server sent no body',
            message: 'Could not download the audio engine: the server sent no body.',
          }
        } else {
          streamed = await streamToFile(response.body, archivePath)
          // A download can resolve with a byte count that disagrees with
          // the Content-Length the server declared — a transfer cut
          // short in transit, or a body rewritten on the way. When a
          // length was declared, a disagreement is a failed download:
          // never let the bytes reach the checksum as a mystery
          // mismatch, and never install them.
          const declaredHeader = response.headers.get('content-length')
          const declaredLength = declaredHeader === null ? null : Number(declaredHeader)
          if (
            declaredLength !== null &&
            Number.isFinite(declaredLength) &&
            declaredLength !== streamed.bytes
          ) {
            downloadFailure = {
              detail: `the download arrived with the wrong size (expected ${declaredLength} bytes, got ${streamed.bytes})`,
              message:
                `Could not download the audio engine: expected ${declaredLength} bytes ` +
                `but received ${streamed.bytes}.`,
            }
          }
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        downloadFailure = {
          detail,
          message: `Could not download the audio engine: ${detail}`,
        }
      }
      if (downloadFailure) {
        lastFailure = { kind: 'download', message: downloadFailure.message }
        if (attempt < MAX_DOWNLOAD_ATTEMPTS) {
          console.log(
            `Attempt ${attempt} of ${MAX_DOWNLOAD_ATTEMPTS}: the download failed (${downloadFailure.detail}); trying again…`,
          )
        }
        continue
      }

      console.log('Checking the download is exactly the pinned build…')
      const actualSha256 = streamed.sha256.toLowerCase()
      if (actualSha256 === expectedSha256) {
        verified = true
        console.log('Checksum verified.')
      } else {
        lastFailure = { kind: 'checksum', actualSha256 }
        if (attempt < MAX_DOWNLOAD_ATTEMPTS) {
          console.log(
            `Attempt ${attempt} of ${MAX_DOWNLOAD_ATTEMPTS}: the download did not match its pinned checksum ` +
              `(expected ${expectedSha256}, got ${actualSha256}); discarding it and downloading again…`,
          )
        }
      }
    }
    if (!verified) {
      if (lastFailure?.kind === 'checksum') {
        fail(
          'FFMPEG_BUNDLE_CHECKSUM_MISMATCH',
          'The downloaded audio engine does not match its pinned checksum, so it was NOT installed. ' +
            `Expected ${expectedSha256}, got ${lastFailure.actualSha256}.`,
        )
      }
      fail(
        'FFMPEG_BUNDLE_DOWNLOAD_FAILED',
        lastFailure?.message ?? 'Could not download the audio engine.',
      )
    }

    const extractDir = path.join(tmpDir, 'extracted')
    await mkdir(extractDir, { recursive: true })
    try {
      // Only the binaries and the license are needed — the tarball also
      // carries manpages and model files we would throw away. Never
      // restore the tarball's file ownership (--no-same-owner): as root
      // that tries to chown to the packager's uid and can fail outright.
      await execFileAsync(
        'tar',
        [
          '--no-same-owner',
          '--wildcards',
          '-xf',
          archivePath,
          '-C',
          extractDir,
          '*/ffmpeg',
          '*/ffprobe',
        ],
        { timeout: 120_000 },
      )
      // The license is extracted separately and its failure is ignored:
      // tar exits non-zero when ANY pattern matches nothing, and the
      // license ships as GPLv3.txt in some builds (johnvansickle) and
      // LICENSE.txt in others (BtbN) — never both. Whichever file landed
      // is found below; a tarball with neither simply has no license to
      // preserve, which the activation step notes.
      try {
        await execFileAsync(
          'tar',
          [
            '--no-same-owner',
            '--wildcards',
            '-xf',
            archivePath,
            '-C',
            extractDir,
            '*/GPLv3.txt',
            '*/LICENSE.txt',
          ],
          { timeout: 120_000 },
        )
      } catch {
        // No license file under either name — noted at activation time.
      }
    } catch {
      // Layout surprise: fall back to unpacking everything and searching it.
      await rm(extractDir, { recursive: true, force: true })
      await mkdir(extractDir, { recursive: true })
      try {
        await execFileAsync('tar', ['--no-same-owner', '-xf', archivePath, '-C', extractDir], {
          timeout: 120_000,
        })
      } catch (error) {
        fail(
          'FFMPEG_BUNDLE_EXTRACT_FAILED',
          `Could not unpack the audio engine download: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }

    const ffmpegSource = await findByName(extractDir, 'ffmpeg')
    const ffprobeSource = await findByName(extractDir, 'ffprobe')
    if (!ffmpegSource || !ffprobeSource) {
      fail(
        'FFMPEG_BUNDLE_ARCHIVE_CONTENTS',
        'The audio engine download did not contain both ffmpeg and ffprobe, so nothing was installed.',
      )
    }
    // The license text ships under GPLv3.txt (johnvansickle builds) or
    // LICENSE.txt (BtbN builds); either is preserved as GPLv3.txt beside
    // the installed binaries.
    const licenseSource =
      (await findByName(extractDir, 'GPLv3.txt')) ?? (await findByName(extractDir, 'LICENSE.txt'))

    // Per-binary verification (A05): each extracted binary must match
    // its own pinned checksum when a pin is known. The archive checksum
    // alone cannot catch a manifest whose archive and binaries disagree.
    for (const [binary, source] of [
      ['ffmpeg', ffmpegSource],
      ['ffprobe', ffprobeSource],
    ]) {
      if (!binaryPins[binary]) continue
      const actual = (await sha256OfFile(source)).toLowerCase()
      if (actual !== binaryPins[binary]) {
        fail(
          'FFMPEG_BUNDLE_BINARY_MISMATCH',
          `The extracted ${binary} does not match its pinned checksum, so nothing was installed. ` +
            `Expected ${binaryPins[binary]}, got ${actual}.`,
        )
      }
    }

    console.log('Checking the downloaded audio engine runs…')
    const downloadedVersion = await binaryVersion(ffmpegSource)
    const downloadedProbeVersion = await binaryVersion(ffprobeSource)
    const filters = await binaryFilters(ffmpegSource)
    const missingFilters = ['loudnorm', 'subtitles'].filter((name) => !filters.includes(name))
    if (
      !isPinnedVersion(downloadedVersion, pinnedVersion) ||
      !isPinnedVersion(downloadedProbeVersion, pinnedVersion) ||
      missingFilters.length > 0
    ) {
      fail(
        'FFMPEG_BUNDLE_VERIFY_FAILED',
        !isPinnedVersion(downloadedVersion, pinnedVersion)
          ? `The downloaded ffmpeg reported version ${downloadedVersion ?? 'none'} instead of the pinned ${pinnedVersion}, so nothing was installed.`
          : !isPinnedVersion(downloadedProbeVersion, pinnedVersion)
            ? `The downloaded ffprobe reported version ${downloadedProbeVersion ?? 'none'} instead of the pinned ${pinnedVersion}, so nothing was installed.`
            : `The downloaded ffmpeg is missing required filters (${missingFilters.join(', ')}), so nothing was installed.`,
      )
    }

    // Atomic activation: stage the verified files beside the targets
    // and rename them into place — a rename within one directory is
    // atomic, so an interrupted install leaves the old binary or the
    // new one, never a half-copied file.
    await mkdir(targetDir, { recursive: true })
    const stagingDir = path.join(targetDir, `.staging-${process.pid}`)
    await rm(stagingDir, { recursive: true, force: true })
    await mkdir(stagingDir, { recursive: true })
    try {
      await copyFile(ffmpegSource, path.join(stagingDir, 'ffmpeg'))
      await copyFile(ffprobeSource, path.join(stagingDir, 'ffprobe'))
      await chmod(path.join(stagingDir, 'ffmpeg'), 0o755)
      await chmod(path.join(stagingDir, 'ffprobe'), 0o755)
      if (licenseSource) {
        // The full GPL-3.0 text ships inside the tarball; keep it beside the binaries.
        await copyFile(licenseSource, path.join(stagingDir, 'GPLv3.txt'))
      }
      await rename(path.join(stagingDir, 'ffmpeg'), ffmpegTarget)
      await rename(path.join(stagingDir, 'ffprobe'), ffprobeTarget)
      if (licenseSource) {
        await rename(path.join(stagingDir, 'GPLv3.txt'), path.join(targetDir, 'GPLv3.txt'))
      } else {
        console.log(
          'Note: no license file (GPLv3.txt or LICENSE.txt) was found in the download, so no license file was copied.',
        )
      }
    } finally {
      await rm(stagingDir, { recursive: true, force: true })
    }

    console.log(`Audio engine ready: ffmpeg ${downloadedVersion} installed in ${targetDir}.`)
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
}

main().catch((error) => {
  const code = error instanceof BundleError ? error.code : 'FFMPEG_BUNDLE_FAILED'
  console.error(
    `Audio engine install failed [${code}]: ${error instanceof Error ? error.message : String(error)}`,
  )
  process.exit(1)
})
