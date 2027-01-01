// CARP-06 browser proof — headless runner.
//
// Serves this directory on http://127.0.0.1 (a secure context, so
// OPFS and WebCodecs are available) and drives index.html with
// Playwright's Chromium. The page runs the PRODUCTION CARP-06
// modules (bundled from src/ — see README.md): spec qualification,
// the CARP-01 decision, the timeline executor (real WebCodecs AVC +
// AAC encode, in-repo MP4 muxer), the OPFS work journal, and the
// intake client against an in-page contract stub. The runner then
// downloads the exported MP4 and, when ffprobe is available, checks
// the streams independently (codec, dimensions, duration).
//
// Server-side verified finalize against the real app is NOT part of
// this proof (no app/DB here); the receipt records that plainly.
//
// Exit codes: 0 = proof completed, all checks true; 2 = proof
// completed with failed checks; 3 = BLOCKED, no usable browser
// runtime in this environment. BLOCKED is a valid outcome, never
// dress it up as a pass.
//
// Usage: node run.mjs [--out receipt.json]
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { readFile, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const DIR = fileURLToPath(new URL('.', import.meta.url))
const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
}
const outPath = process.argv.includes('--out')
  ? process.argv[process.argv.indexOf('--out') + 1]
  : null

const server = createServer(async (req, res) => {
  const name = req.url === '/' ? 'index.html' : req.url.slice(1)
  try {
    const body = await readFile(join(DIR, name))
    res.writeHead(200, { 'content-type': MIME[extname(name)] ?? 'application/octet-stream' })
    res.end(body)
  } catch {
    res.writeHead(404)
    res.end('not found')
  }
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port

let chromium
try {
  ;({ chromium } = await import('playwright'))
} catch {
  console.log('BLOCKED: playwright is not installed in this environment.')
  server.close()
  process.exit(3)
}
let browser
try {
  browser = await chromium.launch()
} catch (error) {
  console.log(`BLOCKED: chromium launch failed: ${String(error.message).split('\n')[0]}`)
  server.close()
  process.exit(3)
}

const page = await browser.newPage()
await page.goto(`http://127.0.0.1:${port}/index.html`)
await page.waitForFunction(() => window.__carp06?.done, null, { timeout: 120_000 })
const proof = await page.evaluate(() => window.__carp06)
const receipt = {
  proof: 'CARP-06',
  browser: await browser.version().catch(() => 'unknown'),
  checks: { ...proof.checks },
  detail: proof.detail,
  ffprobe: 'not-run',
}

if (proof.checks.artifactPresent) {
  const downloadPath = join(DIR, 'export-proof.mp4')
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 30_000 }).catch(() => null),
    page.evaluate(() => {
      const anchor = document.createElement('a')
      anchor.href = window.__carp06DownloadUrl
      anchor.download = 'export-proof.mp4'
      anchor.click()
    }),
  ])
  if (download) {
    await download.saveAs(downloadPath)
    try {
      const { stdout } = await run('ffprobe', [
        '-v',
        'error',
        '-show_streams',
        '-show_format',
        '-of',
        'json',
        downloadPath,
      ])
      const probe = JSON.parse(stdout)
      const video = probe.streams?.find((stream) => stream.codec_type === 'video')
      const audio = probe.streams?.find((stream) => stream.codec_type === 'audio')
      receipt.checks.ffprobeVideoAvc = video?.codec_name === 'h264'
      receipt.checks.ffprobeDimensions = video?.width === 640 && video?.height === 360
      receipt.checks.ffprobeAudioAac = audio?.codec_name === 'aac'
      receipt.checks.ffprobeDuration = Math.abs(Number(probe.format?.duration ?? 0) - 2) < 0.2
      receipt.ffprobe = 'ran'
    } catch {
      receipt.ffprobe = 'unavailable'
    }
  }
}

await browser.close()
server.close()
const failed = Object.entries(receipt.checks).filter(([, ok]) => !ok)
console.log(JSON.stringify(receipt, null, 2))
if (outPath) await writeFile(outPath, JSON.stringify(receipt, null, 2))
process.exit(failed.length ? 2 : 0)
