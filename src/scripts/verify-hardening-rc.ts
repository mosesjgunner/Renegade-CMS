/**
 * HARD-14 / HC-133: the release-candidate hardening runner.
 *
 * The PR gate (`npm run verify:release`) deliberately contains no
 * destructive, drill, or soak stage. This runner produces the
 * RC-only receipts the final gate (HARD-15) consumes, driven by the
 * classification manifest at docs/v1/hard/hardening-gates.json:
 *
 * - It validates the manifest first: every named entry point must
 *   exist on disk, so the classification cannot rot silently.
 * - It runs the fault-injection suite (the scriptable destructive
 *   legs) against the acceptance database.
 * - With `--with-dr` it also runs the backup/restore DR proof,
 *   which creates and drops its own scratch databases.
 * - Receipts that cannot be produced by this runner in bounded
 *   time (the restore rehearsal is operator-invoked; the soak has
 *   a 72-hour required duration) are printed as NOT RUN with their
 *   commands — a release gate reading this output must treat them
 *   as incomplete, never as passed.
 *
 * Exit code is non-zero when the manifest is invalid or any leg
 * this runner executed failed. NOT RUN receipts are reported
 * loudly but do not change the exit code: the verdict belongs to
 * the final gate, this runner's job is honest receipts.
 *
 * Env: DATABASE_URL (a *_release_acceptance database), supplied the
 * same way as the integration suite.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const manifestPath = resolve(repoRoot, 'docs/v1/hard/hardening-gates.json')

type RcEntry = {
  id: string
  name: string
  command: string
  entry: string
  mandatoryForRelease: boolean
  requiredDurationHours?: number
  status?: string
}

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
  prGate: { entry: string }
  rcOnly: RcEntry[]
}

let failures = 0
const receipts: { id: string; verdict: string }[] = []

console.log('==> hardening-rc [manifest validation]')
const entriesToCheck = [
  { id: 'pr-gate', entry: manifest.prGate.entry },
  ...manifest.rcOnly.map((entry) => ({ id: entry.id, entry: entry.entry })),
]
for (const { id, entry } of entriesToCheck) {
  if (!existsSync(resolve(repoRoot, entry))) {
    failures++
    console.error(`FAIL  manifest entry ${id}: ${entry} does not exist`)
  }
}
if (failures === 0) console.log('PASS  manifest validation — all entry points exist')

const withDr = process.argv.includes('--with-dr')
const tsx = resolve(repoRoot, 'node_modules/.bin/tsx')

function runLeg(id: string, command: string, args: string[], env = process.env): void {
  console.log(`\n==> hardening-rc [${id}]`)
  try {
    execFileSync(command, args, { env, stdio: 'inherit' })
    receipts.push({ id, verdict: 'PASS' })
    console.log(`PASS  hardening-rc [${id}]`)
  } catch {
    failures++
    receipts.push({ id, verdict: 'FAIL' })
    console.error(`FAIL  hardening-rc [${id}]`)
  }
}

runLeg('fault-suite', tsx, [resolve(repoRoot, 'src/scripts/hard14-fault-suite.ts')])

if (withDr) {
  runLeg('dr-proof', 'bash', [resolve(repoRoot, 'scripts/hard09-dr-proof.sh')])
} else {
  receipts.push({ id: 'dr-proof', verdict: 'NOT RUN (pass --with-dr to execute)' })
}

for (const entry of manifest.rcOnly) {
  if (entry.id === 'fault-suite' || entry.id === 'dr-proof') continue
  receipts.push({
    id: entry.id,
    verdict: `NOT RUN — ${entry.status ?? `operator/RC receipt: ${entry.command}`}`,
  })
}

console.log('\n==> hardening-rc receipts')
for (const receipt of receipts) console.log(`  ${receipt.id}: ${receipt.verdict}`)
const notRun = receipts.filter((receipt) => receipt.verdict.startsWith('NOT RUN'))
if (notRun.length > 0) {
  console.log(
    `\nRELEASE GATE INCOMPLETE: ${notRun.length} mandatory receipt(s) NOT RUN (${notRun
      .map((receipt) => receipt.id)
      .join(', ')}). The final gate must not read this as a pass.`,
  )
}
if (failures > 0) {
  console.error(`\nHARDENING RC: ${failures} failure(s)`)
  process.exitCode = 1
} else {
  console.log('\nHARDENING RC: all executed legs PASS')
}
