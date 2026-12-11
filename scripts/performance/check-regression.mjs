#!/usr/bin/env node
/**
 * PERF-14 — consolidated deterministic regression gate.
 *
 * One entry point for the deterministic half of the regression
 * record (scripts/performance/regression-record.json):
 *
 *   1. Record self-consistency: every budget/profile carries a valid
 *      status; a `pass` requires evidence; a `not-run`/`blocked`
 *      requires a reason; every exception is owned, justified and
 *      time-bounded; every ratchet command exists as an npm script.
 *   2. The deterministic ratchets themselves, run as their shipped
 *      CLIs: privileged calls, import cycles, architecture
 *      boundaries, RC4 ledger.
 *   3. The presentation-bundle gate — deterministic but requiring a
 *      production build. When no `.next` build tree exists it is
 *      reported SKIPPED with the reason, never as a pass (the budget
 *      values lock at the frozen candidate; CI runs the gate against
 *      its build).
 *
 * Noisy host-dependent performance tests (latency, soak, envelope)
 * are deliberately NOT here: they are measurement vehicles whose
 * results land in the record as evidence, not thresholds this gate
 * hard-asserts. Wired into the existing release gate as the
 * `regression ratchets` stage of verify:release — this script is a
 * consolidation of the existing architecture, not a competing gate.
 *
 * Usage: node scripts/performance/check-regression.mjs [--record <path>]
 * Exit 0 only when the record is consistent and every run ratchet passes.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const recordFlag = args.indexOf('--record')
const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(scriptDir, '..', '..')
const recordPath =
  recordFlag >= 0 ? resolve(args[recordFlag + 1]) : join(scriptDir, 'regression-record.json')

let failures = 0
const verdict = (name, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

// --- 1. Record self-consistency -------------------------------------------
const record = JSON.parse(readFileSync(recordPath, 'utf8'))
const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
const problems = []
const budgetStatuses = new Set(['pass', 'fail', 'not-run'])
for (const budget of record.budgets ?? []) {
  if (!budgetStatuses.has(budget.status)) problems.push(`budget ${budget.id}: invalid status`)
  if (budget.status === 'pass' && !budget.evidence)
    problems.push(`budget ${budget.id}: status pass without evidence`)
  if (budget.status === 'not-run' && !budget.reason)
    problems.push(`budget ${budget.id}: status not-run without a reason`)
  if (budget.status === 'fail') problems.push(`budget ${budget.id}: status is fail`)
}
const profileStatuses = new Set(['executed', 'blocked'])
for (const profile of record.profiles ?? []) {
  if (!profileStatuses.has(profile.status)) problems.push(`profile ${profile.id}: invalid status`)
  if (profile.status === 'executed' && !profile.evidence)
    problems.push(`profile ${profile.id}: executed without evidence`)
  if (profile.status === 'blocked' && !profile.reason)
    problems.push(`profile ${profile.id}: blocked without a reason`)
}
for (const exception of record.exceptions ?? []) {
  if (!exception.owner || !exception.justification || !exception.expires)
    problems.push(`exception ${exception.id}: must be owned, justified and time-bounded`)
}
for (const ratchet of record.ratchets ?? []) {
  if (!pkg.scripts?.[ratchet.command])
    problems.push(`ratchet ${ratchet.id}: npm script "${ratchet.command}" does not exist`)
}
verdict(
  'regression record self-consistency',
  problems.length === 0,
  problems.length
    ? problems.join('; ')
    : `${record.budgets.length} budgets, ${record.profiles.length} profiles, ${record.exceptions.length} exceptions`,
)

// --- 2. Deterministic ratchets --------------------------------------------
const ratchetScripts = [
  ['privileged calls', 'scripts/scan-privileged-calls.mjs'],
  ['import cycles', 'scripts/check-import-cycles.mjs'],
  ['architecture boundaries', 'scripts/check-boundaries.mjs'],
  ['rc4 ledger', 'scripts/check-rc4-ledger.mjs'],
]
for (const [name, script] of ratchetScripts) {
  try {
    execFileSync(process.execPath, [join(repoRoot, script)], { stdio: 'pipe' })
    verdict(`ratchet: ${name}`, true)
  } catch (error) {
    const output = `${error.stdout ?? ''}${error.stderr ?? ''}`.trim().split('\n')
    verdict(`ratchet: ${name}`, false, output.slice(-2).join(' | ') || 'ratchet failed')
  }
}

// --- 3. Presentation-bundle gate (requires a build) ------------------------
if (existsSync(join(repoRoot, '.next', 'server', 'app'))) {
  try {
    execFileSync(process.execPath, [join(repoRoot, 'scripts/verify-presentation-bundles.mjs')], {
      stdio: 'pipe',
    })
    verdict('ratchet: presentation bundles', true)
  } catch (error) {
    const output = `${error.stdout ?? ''}${error.stderr ?? ''}`.trim().split('\n')
    verdict('ratchet: presentation bundles', false, output.slice(-2).join(' | ') || 'gate failed')
  }
} else {
  console.log(
    'SKIP  ratchet: presentation bundles — no production build tree (.next) present; the gate runs against CI builds and its budget values lock at the frozen candidate (EX-P14-1). A skip is not a pass.',
  )
}

if (failures > 0) {
  console.error(`FAIL: regression gate — ${failures} check(s) failed.`)
  process.exit(1)
}
console.log('PASS: regression gate — record consistent, deterministic ratchets green.')
