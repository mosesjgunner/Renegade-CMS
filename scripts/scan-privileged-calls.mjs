#!/usr/bin/env node
/**
 * RC4-14 (area #89): privileged-call inventory and ratchet.
 *
 * "No new undocumented privileged calls" needs an inventory before it can
 * be a gate. This scan walks every .ts/.tsx file under src/ (excluding
 * .d.ts) and counts four privileged-call classes per file:
 *
 *   overrideAccess  `overrideAccess: true` on Payload local-API calls —
 *                   bypasses collection access control; legitimate only
 *                   where a route/task gate has already authorized the
 *                   operation, or in operator-invoked tooling.
 *   payloadDb       `payload.db.` — direct adapter access (transactions,
 *                   pool, sessions, teardown) below the local API.
 *   processEnv      `process.env.<name>` / `process.env[...]` reads —
 *                   configuration and secrets entering the process.
 *   adminRoute      route.ts files under src/app/**\/api/admin/** —
 *                   the admin HTTP surface itself; counted once per file.
 *
 * Counts are OCCURRENCES (global regex matches per file), not matching
 * lines — a line with two reads counts twice. Baseline:
 * docs/rc4/privileged-call-baseline.json, keyed by file × class, every
 * entry carrying a justification.
 *
 * Ratchet semantics (mirrored by tests/unit/rc414-privileged-calls.test.ts):
 *   - a file appearing in a class with no baseline entry fails;
 *   - a count ABOVE the baseline fails;
 *   - a baseline entry without a justification fails;
 *   - decreases (including a file dropping out of a class entirely) do
 *     NOT fail — they are reported as ratchet-down candidates so the
 *     baseline can be shrunk deliberately in a follow-up change.
 *
 * Regenerate deliberately with:
 *   node scripts/scan-privileged-calls.mjs --write-baseline
 * Regeneration preserves existing justifications per file × class; new
 * entries receive the per-class rationale, which a human should replace
 * with a file-specific justification where the pattern differs.
 *
 * Run directly or via `npm run check:privileged-calls`.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

export const BASELINE_PATH = 'docs/rc4/privileged-call-baseline.json'

export const CLASS_DEFINITIONS = {
  overrideAccess: {
    label: 'Payload local-API calls with overrideAccess: true',
    pattern: /overrideAccess:\s*true\b/g,
    rationale:
      'Payload local-API call with overrideAccess inside server-side code; access is ' +
      'enforced by the calling route/task gate (or the code is operator-invoked tooling). ' +
      'Replace with a file-specific justification where the pattern differs.',
  },
  payloadDb: {
    label: 'Direct Payload adapter access (payload.db.)',
    pattern: /\bpayload\.db\./g,
    rationale:
      'Direct Payload adapter access (transaction lifecycle, pool, sessions or teardown) ' +
      'in server-side code behind a route/task gate or in operator-invoked tooling. ' +
      'Replace with a file-specific justification where the pattern differs.',
  },
  processEnv: {
    label: 'process.env reads',
    pattern: /\bprocess\.env(?:\.[A-Za-z_$][\w$]*|\[[^\]]*\])/g,
    rationale:
      'process.env read at a configuration/provider boundary. Replace with a ' +
      'file-specific justification naming what is read and why this file reads it directly.',
  },
  adminRoute: {
    label: 'Admin API route files (src/app/**/api/admin/**/route.ts)',
    pattern: null,
    rationale:
      'Admin API route file; the handler must authenticate/authorize the operator itself. ' +
      'Inventoried so any new admin surface is a deliberate, reviewed addition.',
  },
}

export const CLASS_NAMES = Object.keys(CLASS_DEFINITIONS)

const adminRoutePattern = /^src\/app\/(?:.*\/)?api\/admin\/(?:.*\/)?route\.ts$/

/** Every .ts/.tsx source file under src/, as repo-relative paths, sorted. */
export function collectSourceFiles(repoRoot) {
  const srcRoot = join(repoRoot, 'src')
  const files = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry)
      if (statSync(path).isDirectory()) walk(path)
      else if (/\.tsx?$/.test(entry) && !entry.endsWith('.d.ts'))
        files.push(path.replace(`${repoRoot}/`, ''))
    }
  }
  walk(srcRoot)
  return files.sort()
}

const countMatches = (text, pattern) => {
  pattern.lastIndex = 0
  return [...text.matchAll(pattern)].length
}

/**
 * Scan the tree. Returns entries sorted by (class, file):
 * [{ file, class, count }] with count >= 1 only.
 */
export function scanPrivilegedCalls(repoRoot) {
  const entries = []
  for (const file of collectSourceFiles(repoRoot)) {
    const text = readFileSync(join(repoRoot, file), 'utf8')
    for (const className of CLASS_NAMES) {
      const definition = CLASS_DEFINITIONS[className]
      const count = definition.pattern
        ? countMatches(text, definition.pattern)
        : adminRoutePattern.test(file)
          ? 1
          : 0
      if (count > 0) entries.push({ file, class: className, count })
    }
  }
  return entries.sort((a, b) =>
    a.class === b.class ? a.file.localeCompare(b.file) : a.class.localeCompare(b.class),
  )
}

export const entryKey = (entry) => `${entry.class}\n${entry.file}`

export function loadBaseline(repoRoot, baselinePath = BASELINE_PATH) {
  return JSON.parse(readFileSync(join(repoRoot, baselinePath), 'utf8'))
}

/**
 * Compare a fresh scan against the baseline.
 * failures: newEntries, increases, unjustified.
 * decreases: ratchet-down candidates (reported, never failures).
 */
export function comparePrivilegedCalls(current, baseline) {
  const baselineByKey = new Map((baseline.entries ?? []).map((entry) => [entryKey(entry), entry]))
  const currentByKey = new Map(current.map((entry) => [entryKey(entry), entry]))
  const newEntries = []
  const increases = []
  const decreases = []
  for (const entry of current) {
    const accepted = baselineByKey.get(entryKey(entry))
    if (!accepted) newEntries.push(entry)
    else if (entry.count > accepted.count) increases.push({ ...entry, baseline: accepted.count })
    else if (entry.count < accepted.count) decreases.push({ ...entry, baseline: accepted.count })
  }
  for (const entry of baseline.entries ?? [])
    if (!currentByKey.has(entryKey(entry))) decreases.push({ ...entry, count: 0 })
  const unjustified = (baseline.entries ?? []).filter(
    (entry) => typeof entry.justification !== 'string' || entry.justification.trim() === '',
  )
  return { newEntries, increases, decreases, unjustified }
}

/** Per-class totals for an entry list: { className: { files, occurrences } }. */
export function summarize(entries) {
  const totals = {}
  for (const className of CLASS_NAMES) totals[className] = { files: 0, occurrences: 0 }
  for (const entry of entries) {
    totals[entry.class].files += 1
    totals[entry.class].occurrences += entry.count
  }
  return totals
}

function writeBaseline(repoRoot, baselinePath = BASELINE_PATH) {
  const current = scanPrivilegedCalls(repoRoot)
  let existing = { entries: [] }
  if (existsSync(join(repoRoot, baselinePath))) existing = loadBaseline(repoRoot, baselinePath)
  const justificationByKey = new Map(
    (existing.entries ?? []).map((entry) => [entryKey(entry), entry.justification ?? '']),
  )
  const entries = current.map((entry) => ({
    ...entry,
    justification:
      justificationByKey.get(entryKey(entry)) || CLASS_DEFINITIONS[entry.class].rationale,
  }))
  const baseline = {
    version: 1,
    description:
      'RC4-14 privileged-call inventory baseline (area #89): per-file occurrence counts ' +
      'for overrideAccess: true, payload.db., process.env reads and admin route files ' +
      'under src/, each with a justification. Regenerate deliberately with ' +
      '`node scripts/scan-privileged-calls.mjs --write-baseline`; existing justifications ' +
      'are preserved per file x class and new entries receive the per-class rationale.',
    classes: Object.fromEntries(
      CLASS_NAMES.map((className) => [
        className,
        {
          label: CLASS_DEFINITIONS[className].label,
          rationale: CLASS_DEFINITIONS[className].rationale,
        },
      ]),
    ),
    entries,
  }
  writeFileSync(join(repoRoot, baselinePath), JSON.stringify(baseline, null, 2) + '\n')
  const totals = summarize(entries)
  console.log(`Wrote ${baselinePath}: ${entries.length} file x class entries.`)
  for (const className of CLASS_NAMES)
    console.log(
      `  - ${className}: ${totals[className].files} files, ${totals[className].occurrences} occurrences`,
    )
}

function main() {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  if (process.argv.includes('--write-baseline')) {
    writeBaseline(repoRoot)
    return
  }
  const current = scanPrivilegedCalls(repoRoot)
  const baseline = loadBaseline(repoRoot)
  const { newEntries, increases, decreases, unjustified } = comparePrivilegedCalls(
    current,
    baseline,
  )
  const failures = []
  for (const entry of newEntries)
    failures.push(
      `NEW privileged call: ${entry.file} uses ${entry.class} (${entry.count}) with no baseline entry`,
    )
  for (const entry of increases)
    failures.push(
      `privileged-call count grew: ${entry.file} ${entry.class} ${entry.baseline} -> ${entry.count}`,
    )
  for (const entry of unjustified)
    failures.push(`baseline entry without a justification: ${entry.file} (${entry.class})`)
  if (failures.length) {
    console.error(`Privileged-call ratchet: FAIL (${failures.length} problem(s))`)
    for (const failure of failures) console.error(`  - ${failure}`)
    process.exit(1)
  }
  console.log('Privileged-call ratchet: PASS')
  const totals = summarize(current)
  for (const className of CLASS_NAMES)
    console.log(
      `  - ${className}: ${totals[className].files} files, ${totals[className].occurrences} occurrences`,
    )
  if (decreases.length) {
    console.log(`  - ${decreases.length} ratchet-down candidate(s) (counts below baseline):`)
    for (const entry of decreases)
      console.log(`      ${entry.file} (${entry.class}): ${entry.baseline} -> ${entry.count}`)
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main()
