import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { gzipSync } from 'node:zlib'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const repoRoot = path.resolve(__dirname, '../..')
const scriptPath = path.join(repoRoot, 'scripts', 'install-bundled-ffmpeg.mjs')

const FAKE_FFMPEG = `#!/bin/sh
if [ "$1" = "-version" ] || [ "$1" = "--version" ]; then
  echo "ffmpeg version n7.1.5-12-g1fdbca85aa-20260731 Copyright (c) 2000-2026 the FFmpeg developers"
  exit 0
fi
if [ "$1" = "-filters" ]; then
  echo "Filters:"
  echo " ... loudnorm          A->A       Loudness normalizer"
  echo " ... subtitles         V->V       Render text subtitles onto input video"
  exit 0
fi
exit 0
`

const FAKE_FFPROBE = `#!/bin/sh
if [ "$1" = "-version" ] || [ "$1" = "--version" ]; then
  echo "ffprobe version n7.1.5-12-g1fdbca85aa-20260731 Copyright (c) 2007-2026 the FFmpeg developers"
  exit 0
fi
exit 0
`

type RunResult = { code: number; stdout: string; stderr: string }

const runInstaller = async (dir: string, env: Record<string, string>): Promise<RunResult> => {
  try {
    const { stdout, stderr } = await execFileAsync('node', [scriptPath, '--dir', dir], {
      cwd: repoRoot,
      env: { ...process.env, ...env },
      timeout: 60_000,
    })
    return { code: 0, stdout: String(stdout), stderr: String(stderr) }
  } catch (error) {
    const failed = error as { code?: number; stdout?: string; stderr?: string }
    return {
      code: typeof failed.code === 'number' ? failed.code : 1,
      stdout: String(failed.stdout ?? ''),
      stderr: String(failed.stderr ?? ''),
    }
  }
}

describe('bundled ffmpeg installer script', () => {
  let workDir: string
  let server: Server
  let bundleUrl: string
  let bundleSha256: string
  let ffmpegFixtureSha256: string
  let ffprobeFixtureSha256: string
  let baseUrl: string
  const requestCounts = new Map<string, number>()

  beforeAll(async () => {
    workDir = await mkdtemp(path.join(os.tmpdir(), 'ffmpeg-bundle-test-'))
    const fixtureDir = path.join(workDir, 'ffmpeg-7.1.5-amd64-static')
    await mkdir(fixtureDir, { recursive: true })
    const ffmpegPath = path.join(fixtureDir, 'ffmpeg')
    const ffprobePath = path.join(fixtureDir, 'ffprobe')
    await writeFile(ffmpegPath, FAKE_FFMPEG)
    await writeFile(ffprobePath, FAKE_FFPROBE)
    // The pinned BtbN tarball ships the license text as LICENSE.txt; the
    // installer must still preserve it as GPLv3.txt beside the binaries.
    await writeFile(path.join(fixtureDir, 'LICENSE.txt'), 'GNU GENERAL PUBLIC LICENSE\n')
    await chmod(ffmpegPath, 0o755)
    await chmod(ffprobePath, 0o755)
    ffmpegFixtureSha256 = createHash('sha256')
      .update(await readFile(ffmpegPath))
      .digest('hex')
    ffprobeFixtureSha256 = createHash('sha256')
      .update(await readFile(ffprobePath))
      .digest('hex')

    const archivePath = path.join(workDir, 'fixture.tar.xz')
    await execFileAsync('tar', ['-cJf', archivePath, '-C', workDir, 'ffmpeg-7.1.5-amd64-static'])
    const archive = await readFile(archivePath)
    bundleSha256 = createHash('sha256').update(archive).digest('hex')

    // The same archive with junk appended: valid bytes arrive, but the
    // checksum no longer matches — a download corrupted in transit.
    const corruptedArchive = Buffer.concat([archive, Buffer.from('corrupted-in-transit')])
    // The archive gzip-encoded for the wire: a fetch client transparently
    // decodes it, so the download resolves with MORE bytes than the
    // declared Content-Length — a body whose size disagrees with its
    // declaration.
    const gzippedArchive = gzipSync(archive)
    server = createServer((request, response) => {
      const count = (requestCounts.get(request.url ?? '') ?? 0) + 1
      requestCounts.set(request.url ?? '', count)
      if (request.url === '/hang.tar.xz') {
        // Never responds: the installer's explicit download timeout is
        // the only thing that can end this attempt.
        return
      }
      if (request.url === '/fixture.tar.xz') {
        response.writeHead(200, { 'content-type': 'application/x-xz' })
        response.end(archive)
        return
      }
      if (request.url === '/flaky-checksum.tar.xz') {
        response.writeHead(200, { 'content-type': 'application/x-xz' })
        response.end(count === 1 ? corruptedArchive : archive)
        return
      }
      if (request.url === '/always-corrupt.tar.xz') {
        response.writeHead(200, { 'content-type': 'application/x-xz' })
        response.end(corruptedArchive)
        return
      }
      if (request.url === '/flaky-http.tar.xz') {
        if (count === 1) {
          response.writeHead(500)
          response.end()
          return
        }
        response.writeHead(200, { 'content-type': 'application/x-xz' })
        response.end(archive)
        return
      }
      if (request.url === '/truncated.tar.xz') {
        if (count === 1) {
          // Declares the full archive length, then the connection drops
          // after a few bytes — a download cut short in transit.
          response.writeHead(200, {
            'content-type': 'application/x-xz',
            'content-length': String(archive.length),
          })
          response.end(archive.subarray(0, 64))
          return
        }
        response.writeHead(200, { 'content-type': 'application/x-xz' })
        response.end(archive)
        return
      }
      if (request.url === '/wrong-size.tar.xz') {
        if (count === 1) {
          // The declared Content-Length describes the on-the-wire gzip
          // body; the client decodes it and ends up holding the full
          // archive — a resolved download whose byte count disagrees
          // with its declaration.
          response.writeHead(200, {
            'content-type': 'application/x-xz',
            'content-encoding': 'gzip',
            'content-length': String(gzippedArchive.length),
          })
          response.end(gzippedArchive)
          return
        }
        response.writeHead(200, { 'content-type': 'application/x-xz' })
        response.end(archive)
        return
      }
      response.writeHead(404)
      response.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('fixture server has no port')
    baseUrl = `http://127.0.0.1:${address.port}`
    bundleUrl = `${baseUrl}/fixture.tar.xz`
  })

  afterAll(async () => {
    server.closeAllConnections?.()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(workDir, { recursive: true, force: true })
  })

  it('installs a checksum-verified fixture, then skips on the second run', async () => {
    const targetDir = path.join(workDir, 'installed')
    const env = { FFMPEG_BUNDLE_URL: bundleUrl, FFMPEG_BUNDLE_SHA256: bundleSha256 }

    const first = await runInstaller(targetDir, env)
    expect(first.code, first.stderr).toBe(0)
    expect(first.stdout).toContain('Checksum verified.')
    expect(first.stdout).toContain('Audio engine ready: ffmpeg n7.1.5-12-g1fdbca85aa-20260731')
    expect(existsSync(path.join(targetDir, 'ffmpeg'))).toBe(true)
    expect(existsSync(path.join(targetDir, 'ffprobe'))).toBe(true)
    expect(existsSync(path.join(targetDir, 'GPLv3.txt'))).toBe(true)

    const second = await runInstaller(targetDir, env)
    expect(second.code, second.stderr).toBe(0)
    expect(second.stdout).toContain('already installed')
  })

  it('fails closed on a checksum mismatch and installs no binary', async () => {
    const targetDir = path.join(workDir, 'corrupted')
    const result = await runInstaller(targetDir, {
      FFMPEG_BUNDLE_URL: bundleUrl,
      FFMPEG_BUNDLE_SHA256: '0'.repeat(64),
    })
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain('FFMPEG_BUNDLE_CHECKSUM_MISMATCH')
    expect(existsSync(path.join(targetDir, 'ffmpeg'))).toBe(false)
    expect(existsSync(path.join(targetDir, 'ffprobe'))).toBe(false)
  })

  it('retries a corrupted download and installs the verified build', async () => {
    const targetDir = path.join(workDir, 'flaky-checksum')
    const result = await runInstaller(targetDir, {
      FFMPEG_BUNDLE_URL: `${baseUrl}/flaky-checksum.tar.xz`,
      FFMPEG_BUNDLE_SHA256: bundleSha256,
    })
    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout).toContain('did not match its pinned checksum')
    expect(result.stdout).toContain('Checksum verified.')
    expect(result.stdout).toContain('Audio engine ready: ffmpeg n7.1.5-12-g1fdbca85aa-20260731')
    expect(existsSync(path.join(targetDir, 'ffmpeg'))).toBe(true)
    expect(existsSync(path.join(targetDir, 'ffprobe'))).toBe(true)
    expect(requestCounts.get('/flaky-checksum.tar.xz')).toBe(2)
  })

  it('retries a failed download and installs the verified build', async () => {
    const targetDir = path.join(workDir, 'flaky-http')
    const result = await runInstaller(targetDir, {
      FFMPEG_BUNDLE_URL: `${baseUrl}/flaky-http.tar.xz`,
      FFMPEG_BUNDLE_SHA256: bundleSha256,
    })
    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout).toContain('the download failed')
    expect(result.stdout).toContain('Checksum verified.')
    expect(result.stdout).toContain('Audio engine ready: ffmpeg n7.1.5-12-g1fdbca85aa-20260731')
    expect(existsSync(path.join(targetDir, 'ffmpeg'))).toBe(true)
    expect(existsSync(path.join(targetDir, 'ffprobe'))).toBe(true)
    expect(requestCounts.get('/flaky-http.tar.xz')).toBe(2)
  })

  it('retries a truncated download and installs the verified build', async () => {
    const targetDir = path.join(workDir, 'truncated')
    const result = await runInstaller(targetDir, {
      FFMPEG_BUNDLE_URL: `${baseUrl}/truncated.tar.xz`,
      FFMPEG_BUNDLE_SHA256: bundleSha256,
    })
    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout).toContain('the download failed')
    expect(result.stdout).toContain('Checksum verified.')
    expect(result.stdout).toContain('Audio engine ready: ffmpeg n7.1.5-12-g1fdbca85aa-20260731')
    expect(existsSync(path.join(targetDir, 'ffmpeg'))).toBe(true)
    expect(existsSync(path.join(targetDir, 'ffprobe'))).toBe(true)
    expect(requestCounts.get('/truncated.tar.xz')).toBe(2)
  })

  it('retries a download whose size disagrees with its declared Content-Length', async () => {
    const targetDir = path.join(workDir, 'wrong-size')
    const result = await runInstaller(targetDir, {
      FFMPEG_BUNDLE_URL: `${baseUrl}/wrong-size.tar.xz`,
      FFMPEG_BUNDLE_SHA256: bundleSha256,
    })
    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout).toContain('wrong size')
    expect(result.stdout).toContain('Checksum verified.')
    expect(result.stdout).toContain('Audio engine ready: ffmpeg n7.1.5-12-g1fdbca85aa-20260731')
    expect(existsSync(path.join(targetDir, 'ffmpeg'))).toBe(true)
    expect(existsSync(path.join(targetDir, 'ffprobe'))).toBe(true)
    expect(requestCounts.get('/wrong-size.tar.xz')).toBe(2)
  })

  it('verifies per-binary pins and fails closed when one binary disagrees', async () => {
    const pins = {
      FFMPEG_BUNDLE_URL: bundleUrl,
      FFMPEG_BUNDLE_SHA256: bundleSha256,
      FFMPEG_BUNDLE_FFMPEG_SHA256: ffmpegFixtureSha256,
      FFMPEG_BUNDLE_FFPROBE_SHA256: ffprobeFixtureSha256,
    }
    const okDir = path.join(workDir, 'binary-pins-ok')
    const ok = await runInstaller(okDir, pins)
    expect(ok.code, ok.stderr).toBe(0)
    expect(ok.stdout).toContain('Audio engine ready: ffmpeg n7.1.5-12-g1fdbca85aa-20260731')

    const badDir = path.join(workDir, 'binary-pins-bad')
    const bad = await runInstaller(badDir, {
      ...pins,
      FFMPEG_BUNDLE_FFPROBE_SHA256: 'f'.repeat(64),
    })
    expect(bad.code).not.toBe(0)
    expect(bad.stderr).toContain('FFMPEG_BUNDLE_BINARY_MISMATCH')
    expect(existsSync(path.join(badDir, 'ffmpeg'))).toBe(false)
    expect(existsSync(path.join(badDir, 'ffprobe'))).toBe(false)
  })

  it('re-hashes installed binaries on the fast path when pins are known', async () => {
    const pins = {
      FFMPEG_BUNDLE_URL: bundleUrl,
      FFMPEG_BUNDLE_SHA256: bundleSha256,
      FFMPEG_BUNDLE_FFMPEG_SHA256: ffmpegFixtureSha256,
      FFMPEG_BUNDLE_FFPROBE_SHA256: ffprobeFixtureSha256,
    }
    const targetDir = path.join(workDir, 'fast-path-hash')
    const first = await runInstaller(targetDir, pins)
    expect(first.code, first.stderr).toBe(0)

    const intact = await runInstaller(targetDir, pins)
    expect(intact.code, intact.stderr).toBe(0)
    expect(intact.stdout).toContain('already installed')

    // Tamper with the installed ffprobe: it still reports the pinned
    // version string would no longer even run — the point is the hash
    // no longer matches its pin, so the fast path must not skip.
    const { appendFile } = await import('node:fs/promises')
    await appendFile(path.join(targetDir, 'ffprobe'), 'tampered')
    const before = requestCounts.get('/fixture.tar.xz') ?? 0
    const healed = await runInstaller(targetDir, pins)
    expect(healed.code, healed.stderr).toBe(0)
    expect(healed.stdout).not.toContain('already installed')
    expect(healed.stdout).toContain('did not pass verification')
    expect(requestCounts.get('/fixture.tar.xz')).toBe(before + 1)
    const restored = await readFile(path.join(targetDir, 'ffprobe'), 'utf8')
    expect(restored).toBe(FAKE_FFPROBE)
  })

  it('times out a stalled download instead of hanging forever', async () => {
    const targetDir = path.join(workDir, 'hang')
    const started = Date.now()
    const result = await runInstaller(targetDir, {
      FFMPEG_BUNDLE_URL: `${baseUrl}/hang.tar.xz`,
      FFMPEG_BUNDLE_SHA256: bundleSha256,
      FFMPEG_BUNDLE_DOWNLOAD_TIMEOUT_MS: '400',
    })
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain('FFMPEG_BUNDLE_DOWNLOAD_FAILED')
    expect(Date.now() - started).toBeLessThan(30_000)
    expect(requestCounts.get('/hang.tar.xz')).toBe(3)
    expect(existsSync(path.join(targetDir, 'ffmpeg'))).toBe(false)
  })

  it('gives up after 3 corrupted downloads, fails closed, and installs nothing', async () => {
    const targetDir = path.join(workDir, 'always-corrupt')
    const result = await runInstaller(targetDir, {
      FFMPEG_BUNDLE_URL: `${baseUrl}/always-corrupt.tar.xz`,
      FFMPEG_BUNDLE_SHA256: bundleSha256,
    })
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain('FFMPEG_BUNDLE_CHECKSUM_MISMATCH')
    expect(requestCounts.get('/always-corrupt.tar.xz')).toBe(3)
    expect(existsSync(path.join(targetDir, 'ffmpeg'))).toBe(false)
    expect(existsSync(path.join(targetDir, 'ffprobe'))).toBe(false)
  })
})
