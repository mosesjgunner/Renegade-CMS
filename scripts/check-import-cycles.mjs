#!/usr/bin/env node
/**
 * RC4-14 (area #89, A07): import-cycle ratchet over ALL of src/.
 *
 * tests/unit/import-cycles.test.ts (RC2-DEBT-12) gates the collections
 * boundary over src/collections + src/modules. This ratchet extends the
 * same static VALUE-import graph (type-only imports are erased at compile
 * time and cannot form an executable cycle) to every .ts/.tsx file under
 * src/, computes every strongly connected component with more than one
 * member (Tarjan), and compares the canonical signatures (sorted member
 * paths) against the checked-in baseline at
 * docs/rc4/import-cycle-baseline.json.
 *
 * The ratchet only tightens:
 *   - a cycle that is NOT in the baseline fails (new cycle);
 *   - a baseline entry that no longer exists fails (shrink the baseline
 *     in the same change — a disappearing cycle is progress, but the
 *     baseline must be edited deliberately, never silently);
 *   - a baseline entry without a justification fails.
 *
 * Regenerate the baseline deliberately with:
 *   node scripts/check-import-cycles.mjs --write-baseline
 * Regeneration preserves the justification of every signature that still
 * exists; a brand-new signature is written with an empty justification,
 * which keeps this check failing until a human writes a real one.
 *
 * Run directly or via `npm run check:import-cycles`. The unit-stage
 * gate is tests/unit/rc414-import-cycle-ratchet.test.ts, which imports
 * the pure functions below; this CLI is the operator entrypoint.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const BASELINE_PATH = 'docs/rc4/import-cycle-baseline.json'

const importPattern =
  /(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g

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

function resolveSpecifier(repoRoot, fromFile, specifier, fileSet) {
  const srcRoot = join(repoRoot, 'src')
  let base = null
  if (specifier.startsWith('.')) base = resolve(join(repoRoot, dirname(fromFile)), specifier)
  else if (specifier.startsWith('@/')) base = join(srcRoot, specifier.slice(2))
  if (!base) return null
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, 'index.ts'),
    join(base, 'index.tsx'),
  ]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      const rel = candidate.replace(`${repoRoot}/`, '')
      if (fileSet.has(rel)) return rel
    }
  }
  return null
}

/** Static value-import graph over all of src/: Map<relFile, Set<relFile>>. */
export function buildImportGraph(repoRoot) {
  const sourceFiles = collectSourceFiles(repoRoot)
  const fileSet = new Set(sourceFiles)
  const graph = new Map()
  for (const file of sourceFiles) {
    const edges = new Set()
    const text = readFileSync(join(repoRoot, file), 'utf8')
    for (const match of text.matchAll(importPattern)) {
      if (/^(?:import|export)\s+type\b/.test(match[0])) continue
      const target = resolveSpecifier(repoRoot, file, match[1] ?? match[2], fileSet)
      if (target && target !== file) edges.add(target)
    }
    graph.set(file, edges)
  }
  return graph
}

/** Tarjan's algorithm: every SCC with >1 member, canonicalized. */
export function findCyclicComponents(graph) {
  let index = 0
  const indices = new Map()
  const lowlink = new Map()
  const onStack = new Set()
  const stack = []
  const components = []

  const strongconnect = (node) => {
    indices.set(node, index)
    lowlink.set(node, index)
    index += 1
    stack.push(node)
    onStack.add(node)
    for (const next of graph.get(node) ?? []) {
      if (!indices.has(next)) {
        strongconnect(next)
        lowlink.set(node, Math.min(lowlink.get(node), lowlink.get(next)))
      } else if (onStack.has(next)) {
        lowlink.set(node, Math.min(lowlink.get(node), indices.get(next)))
      }
    }
    if (lowlink.get(node) === indices.get(node)) {
      const component = []
      let member
      do {
        member = stack.pop()
        onStack.delete(member)
        component.push(member)
      } while (member !== node)
      if (component.length > 1) components.push(component.sort())
    }
  }
  for (const node of graph.keys()) if (!indices.has(node)) strongconnect(node)
  return components.sort((a, b) => a.join('\n').localeCompare(b.join('\n')))
}

/** Canonical signature of one SCC: its sorted member paths as a JSON string. */
export function cycleSignature(members) {
  return JSON.stringify([...members].sort())
}

export function loadBaseline(repoRoot, baselinePath = BASELINE_PATH) {
  return JSON.parse(readFileSync(join(repoRoot, baselinePath), 'utf8'))
}

/**
 * Compare current SCCs against the baseline.
 * Returns { newCycles, staleCycles, unjustified } — all must be empty for
 * the ratchet to pass. Disappearing cycles are staleCycles: a failure by
 * design, with instructions to shrink the baseline (ratchet-down).
 */
export function compareCycles(current, baseline) {
  const baselineBySignature = new Map(
    (baseline.cycles ?? []).map((entry) => [cycleSignature(entry.members ?? []), entry]),
  )
  const currentSignatures = new Set(current.map(cycleSignature))
  const newCycles = current.filter((members) => !baselineBySignature.has(cycleSignature(members)))
  const staleCycles = (baseline.cycles ?? []).filter(
    (entry) => !currentSignatures.has(cycleSignature(entry.members ?? [])),
  )
  const unjustified = (baseline.cycles ?? []).filter(
    (entry) => typeof entry.justification !== 'string' || entry.justification.trim() === '',
  )
  return { newCycles, staleCycles, unjustified }
}

function writeBaseline(repoRoot, baselinePath = BASELINE_PATH) {
  const current = findCyclicComponents(buildImportGraph(repoRoot))
  let existing = { cycles: [] }
  if (existsSync(join(repoRoot, baselinePath))) existing = loadBaseline(repoRoot, baselinePath)
  const justificationBySignature = new Map(
    (existing.cycles ?? []).map((entry) => [
      cycleSignature(entry.members ?? []),
      entry.justification ?? '',
    ]),
  )
  const cycles = current.map((members) => ({
    members,
    justification: justificationBySignature.get(cycleSignature(members)) ?? '',
  }))
  const baseline = {
    version: 1,
    description:
      'RC4-14 import-cycle ratchet baseline (area #89 / A07): every strongly connected ' +
      'component with >1 member in the static value-import graph over all of src/. ' +
      'Regenerate deliberately with `node scripts/check-import-cycles.mjs --write-baseline`; ' +
      'new signatures are written with an empty justification and fail the check until a ' +
      'human writes a real one.',
    cycles,
  }
  writeFileSync(join(repoRoot, baselinePath), JSON.stringify(baseline, null, 2) + '\n')
  const missing = cycles.filter((entry) => !entry.justification.trim())
  console.log(
    `Wrote ${baselinePath}: ${cycles.length} cycle cluster${cycles.length === 1 ? '' : 's'}, ` +
      `${cycles.reduce((sum, entry) => sum + entry.members.length, 0)} member files.`,
  )
  if (missing.length) {
    console.error(
      `  ${missing.length} cluster(s) still need a justification before the check passes:`,
    )
    for (const entry of missing) console.error(`  - ${cycleSignature(entry.members)}`)
  }
}

function main() {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  if (process.argv.includes('--write-baseline')) {
    writeBaseline(repoRoot)
    return
  }
  const current = findCyclicComponents(buildImportGraph(repoRoot))
  const baseline = loadBaseline(repoRoot)
  const { newCycles, staleCycles, unjustified } = compareCycles(current, baseline)
  const failures = []
  for (const members of newCycles)
    failures.push(
      `NEW import cycle not in the baseline: ${cycleSignature(members)} — ` +
        'break the cycle, or accept it deliberately via --write-baseline plus a justification',
    )
  for (const entry of staleCycles)
    failures.push(
      `baseline cycle no longer exists: ${cycleSignature(entry.members ?? [])} — ` +
        'the cycle was broken; shrink the baseline with --write-baseline in this same change',
    )
  for (const entry of unjustified)
    failures.push(`baseline cycle without a justification: ${cycleSignature(entry.members ?? [])}`)
  if (failures.length) {
    console.error(`Import-cycle ratchet: FAIL (${failures.length} problem(s))`)
    for (const failure of failures) console.error(`  - ${failure}`)
    process.exit(1)
  }
  console.log('Import-cycle ratchet: PASS')
  console.log(
    `  - ${current.length} accepted cycle clusters, ` +
      `${current.reduce((sum, members) => sum + members.length, 0)} member files, all justified`,
  )
  console.log('  - no new cycles, no stale baseline entries')
}

if (import.meta.url === `file://${process.argv[1]}`) main()
