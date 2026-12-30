// CARP-05B browser proof — headless runner.
//
// Serves this directory on http://127.0.0.1 (a secure context, so
// OPFS and WebCodecs are available) and drives index.html with
// Playwright's Chromium. The page runs the PRODUCTION 05B modules
// (bundled from src/ — see README.md): capability probe, a full
// runBrowserWork pass with the real Worker executor, the OPFS work
// journal, and an interruption/resume reconstruction.
// Exit codes: 0 = proof completed, all checks true; 2 = proof
// completed with failed checks; 3 = BLOCKED, no usable browser
// runtime in this environment (the exact blocker is printed). A
// BLOCKED exit is a valid outcome, never dress it up as a pass.
//
// Usage: node run.mjs [--out receipt.json]
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const DIR = fileURLToPath(new URL('.', import.meta.url))
const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
}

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
await new Promise((r) => server.listen(0, '127.0.0.1', r))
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
} catch (err) {
  console.log(`BLOCKED: chromium launch failed: ${String(err.message).split('\n')[0]}`)
  server.close()
  process.exit(3)
}

const page = await browser.newPage()
await page.goto(`http://127.0.0.1:${port}/index.html`)
await page.waitForFunction(() => window.__CARP05B__ && window.__CARP05B__.done === true, null, {
  timeout: 120_000,
})
const receipt = await page.evaluate(() => window.__CARP05B__)
receipt.browserVersion = browser.version()
await browser.close()
server.close()

const outIdx = process.argv.indexOf('--out')
if (outIdx > -1) {
  const { writeFile } = await import('node:fs/promises')
  await writeFile(process.argv[outIdx + 1], JSON.stringify(receipt, null, 2))
}
console.log(JSON.stringify(receipt, null, 2))
process.exit(receipt.failures.length ? 2 : 0)
