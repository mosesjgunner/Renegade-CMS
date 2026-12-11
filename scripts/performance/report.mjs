#!/usr/bin/env node
/**
 * PERF-14 — regression record report.
 *
 * Renders scripts/performance/regression-record.json as a concise
 * markdown report comparing budget, baseline, candidate and status
 * for every tracked metric, plus the ratchet inventory, the
 * workload-profile coverage matrix and the open exceptions. This is
 * a renderer only: enforcement lives in check-regression.mjs.
 *
 * Usage: node scripts/performance/report.mjs [--record <path>]
 * Prints markdown to stdout.
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const recordFlag = args.indexOf('--record')
const scriptDir = dirname(fileURLToPath(import.meta.url))
const recordPath =
  recordFlag >= 0 ? resolve(args[recordFlag + 1]) : join(scriptDir, 'regression-record.json')

const record = JSON.parse(readFileSync(recordPath, 'utf8'))

const cell = (value) => (value == null || value === '' ? '—' : String(value)).replace(/\|/g, '\\|')

const lines = []
lines.push('# Performance regression report')
lines.push('')
lines.push(`Record: PERF-14 consolidated record v${record.version}, base \`${record.base}\`.`)
lines.push('')
lines.push('## Budgets')
lines.push('')
lines.push('| Metric | Budget | Baseline | Candidate | Status |')
lines.push('| --- | --- | --- | --- | --- |')
for (const budget of record.budgets) {
  lines.push(
    `| ${cell(budget.metric)} | ${cell(budget.budget)} | ${cell(budget.baseline)} | ${cell(budget.candidate)} | ${budget.status.toUpperCase()} |`,
  )
}
lines.push('')
for (const budget of record.budgets) {
  if (budget.reason) lines.push(`- **${budget.id}** (${budget.status}): ${budget.reason}`)
}
lines.push('')
lines.push('## Deterministic ratchets')
lines.push('')
lines.push('| Ratchet | Command | Kind | Gated in |')
lines.push('| --- | --- | --- | --- |')
for (const ratchet of record.ratchets) {
  lines.push(
    `| ${cell(ratchet.name)} | \`npm run ${ratchet.command}\` | ${ratchet.kind} | ${cell(ratchet.gatedIn)} |`,
  )
}
lines.push('')
lines.push('## Workload-profile coverage')
lines.push('')
lines.push('| Profile | Status | Evidence / reason |')
lines.push('| --- | --- | --- |')
for (const profile of record.profiles) {
  lines.push(
    `| ${cell(profile.workload)} | ${profile.status.toUpperCase()} | ${cell(profile.evidence ?? profile.reason)} |`,
  )
}
lines.push('')
lines.push('## Envelope workflow')
lines.push('')
lines.push(
  `Status: ${record.envelope.status.toUpperCase()} — vehicle: ${record.envelope.vehicle}. ${record.envelope.note}`,
)
lines.push('')
lines.push('## Queue soak')
lines.push('')
const soak = record.soak
lines.push(
  `${soak.runs} comparative runs x (${soak.jobsPerRun} healthy + ${soak.failuresPerRun} poison) jobs: drain wall median ${soak.drainWallMs.median} ms (min ${soak.drainWallMs.min}, max ${soak.drainWallMs.max}); invariants allHealthyCompleted=${soak.invariants.allHealthyCompleted}, allFailuresTerminal=${soak.invariants.allFailuresTerminal}, queueReturnedToEmpty=${soak.invariants.queueReturnedToEmpty}. Artifact: ${soak.artifact}.`,
)
lines.push('')
lines.push('## Exceptions (owned, justified, time-bounded)')
lines.push('')
for (const exception of record.exceptions) {
  lines.push(
    `- **${exception.id}** — ${exception.subject}. Owner: ${exception.owner}. Expires: ${exception.expires}. ${exception.justification}`,
  )
}
lines.push('')

console.log(lines.join('\n'))
