#!/usr/bin/env node
/**
 * V1-PERF-02: architectural-boundary ratchet over ALL of src/.
 *
 * Companion to the RC4-14 import-cycle ratchet (scripts/check-import-cycles.mjs,
 * which remains the sole cycle enforcement — this script does not duplicate
 * it). This ratchet enforces two boundary rules from
 * docs/v1/perf/evidence/PERF-02/BOUNDARY-RULES.md:
 *
 *   A. Cross-domain internal edges. A value-import edge whose source and
 *      target live in different domains (see domainOf) and whose target is
 *      NOT on the target domain's public surface (see isPublicSurface) is an
 *      "internal edge". The set of internal edges may only SHRINK versus the
 *      checked-in baseline at docs/v1/perf/boundary-baseline.json:
 *        - a new internal edge fails;
 *        - a baseline edge that no longer exists fails (shrink the baseline
 *          deliberately in the same change — the ratchet only tightens).
 *      Baseline signature: the canonical sorted list of "source -> target"
 *      pairs (mirrors the cycle ratchet's canonical-signature approach).
 *
 *   B. Direct client -> server-only imports: zero tolerance. A file whose
 *      first statement is 'use client' must not directly import:
 *        - a node: builtin (or bare builtin specifier),
 *        - the 'server-only' package,
 *        - 'payload', '@payloadcms/db-postgres' or '@payloadcms/next'
 *          (server-side Payload packages),
 *        - src/payload.config.ts, or any file under src/migrations/.
 *      '@payloadcms/ui' is Payload's client admin UI package and is
 *      explicitly NOT a violation (PERF-02 Worker A false-positive class).
 *      Transitive reachability is a watch item, not this gate — see
 *      docs/v1/perf/evidence/PERF-02/EXCEPTIONS.md.
 *
 * Regenerate the baseline deliberately with:
 *   node scripts/check-boundaries.mjs --write-baseline
 * Regeneration is only legitimate when internal edges were removed (or a
 * human has reviewed and accepted a re-baseline at a PERF gate).
 *
 * Run directly or via `npm run check:boundaries`. The unit-stage gate is
 * tests/unit/perf02-boundary-ratchet.test.ts, which imports the pure
 * functions below; this CLI is the operator entrypoint.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildImportGraph, collectSourceFiles } from './check-import-cycles.mjs'

export const BASELINE_PATH = 'docs/v1/perf/boundary-baseline.json'

/**
 * Domain of a repo-relative src file, following the PERF-02 domain map:
 * each src/modules/<dir> is a domain; files directly under src/modules are
 * the "modules/(root)" domain; each other top-level src area (app,
 * collections, globals, hooks, migrations, scripts) is a domain; a file
 * directly under src/ (payload.config.ts, payload-types.ts, proxy.ts) is
 * its own singleton domain.
 */
export function domainOf(file) {
  const parts = file.split('/')
  if (parts[1] === 'modules') {
    if (parts.length === 3) return 'modules/(root)'
    return `modules/${parts[2]}`
  }
  if (parts.length === 2) return parts[1]
  return parts[1]
}

/**
 * Public surface of a domain: a file directly at the domain root
 * (src/modules/<domain>/<file>, src/collections/<file>, src/<area>/<file>,
 * src/<file>) — including an index.* barrel at that root. Anything deeper
 * is an internal. Exception: src/migrations/ is a generated migration
 * registry, not a domain surface — every file under it is internal (this
 * matches Worker A's worst-target table, which ranks
 * src/migrations/index.ts as the #1 internal target).
 */
export function isPublicSurface(file) {
  const parts = file.split('/')
  if (parts[1] === 'migrations') return false
  if (parts[1] === 'modules') return parts.length <= 4
  return parts.length <= 3
}

/** Canonical signature of one internal edge. */
export function edgeSignature(source, target) {
  return `${source} -> ${target}`
}

/**
 * Every cross-domain value-import edge whose target is internal, as a
 * sorted list of { source, target } (deduplicated by the graph itself).
 */
export function findInternalEdges(graph) {
  const edges = []
  for (const [source, targets] of graph) {
    for (const target of targets) {
      if (domainOf(source) === domainOf(target)) continue
      if (isPublicSurface(target)) continue
      edges.push({ source, target })
    }
  }
  return edges.sort((a, b) =>
    edgeSignature(a.source, a.target).localeCompare(edgeSignature(b.source, b.target)),
  )
}

const nodeBuiltins = new Set([
  'assert',
  'buffer',
  'child_process',
  'cluster',
  'console',
  'crypto',
  'dgram',
  'dns',
  'domain',
  'events',
  'fs',
  'http',
  'http2',
  'https',
  'inspector',
  'module',
  'net',
  'os',
  'path',
  'perf_hooks',
  'process',
  'punycode',
  'querystring',
  'readline',
  'repl',
  'stream',
  'string_decoder',
  'timers',
  'tls',
  'tty',
  'url',
  'util',
  'v8',
  'vm',
  'worker_threads',
  'zlib',
])

const serverOnlyPackages = new Set([
  'server-only',
  'payload',
  '@payloadcms/db-postgres',
  '@payloadcms/next',
])

/** Why a specifier is server-only, or null when it is client-safe. */
export function serverOnlyReason(specifier, resolvedTarget) {
  if (specifier.startsWith('node:') || nodeBuiltins.has(specifier))
    return `node builtin "${specifier}"`
  if (serverOnlyPackages.has(specifier)) return `server-only package "${specifier}"`
  if (resolvedTarget === 'src/payload.config.ts') return 'payload config (src/payload.config.ts)'
  if (resolvedTarget?.startsWith('src/migrations/')) return `migration module (${resolvedTarget})`
  return null
}

const importPattern =
  /(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g

/** True when the file's first statement is a 'use client' directive. */
export function isClientFile(text) {
  return /^\s*(?:\/\/[^\n]*\n\s*|#[^\n]*\n\s*)*['"]use client['"]/.test(text)
}

/**
 * Direct server-only imports from 'use client' files:
 * [{ file, specifier, reason }] sorted by (file, specifier).
 * Resolution of relative/@/ specifiers reuses the value graph's edge set
 * for the file, so a specifier is matched to its resolved target file.
 */
export function findClientServerLeaks(repoRoot, graph) {
  const leaks = []
  for (const file of collectSourceFiles(repoRoot)) {
    const text = readFileSync(join(repoRoot, file), 'utf8')
    if (!isClientFile(text)) continue
    const resolvedTargets = graph.get(file) ?? new Set()
    for (const match of text.matchAll(importPattern)) {
      if (/^(?:import|export)\s+type\b/.test(match[0])) continue
      const specifier = match[1] ?? match[2]
      if (!specifier) continue
      // A relative/@/ specifier is server-only only via its resolved target.
      let resolvedTarget = null
      if (specifier.startsWith('.') || specifier.startsWith('@/')) {
        // The graph holds every resolved target for this file; a specifier
        // that resolved to payload.config / migrations is caught by trying
        // each resolved target (a file imports each target at most once via
        // one specifier, and these two target classes are unique per file
        // in practice — the reason string names the target).
        for (const target of resolvedTargets) {
          const reason = serverOnlyReason(specifier, target)
          if (
            reason &&
            (target === 'src/payload.config.ts' || target.startsWith('src/migrations/'))
          )
            resolvedTarget = target
        }
        if (!resolvedTarget) continue
        leaks.push({ file, specifier, reason: serverOnlyReason(specifier, resolvedTarget) })
        continue
      }
      const reason = serverOnlyReason(specifier, null)
      if (reason) leaks.push({ file, specifier, reason })
    }
  }
  return leaks.sort((a, b) =>
    `${a.file}\n${a.specifier}`.localeCompare(`${b.file}\n${b.specifier}`),
  )
}

export function loadBaseline(repoRoot, baselinePath = BASELINE_PATH) {
  return JSON.parse(readFileSync(join(repoRoot, baselinePath), 'utf8'))
}

/**
 * Compare current internal edges against the baseline.
 * Returns { newEdges, staleEdges } — both must be empty to pass.
 * A disappeared edge is stale: a failure by design, with instructions to
 * shrink the baseline (ratchet-down), mirroring the cycle ratchet.
 */
export function compareInternalEdges(current, baseline) {
  const baselineSignatures = new Set(
    (baseline.internalEdges ?? []).map((entry) => edgeSignature(entry.source, entry.target)),
  )
  const currentSignatures = new Set(
    current.map((entry) => edgeSignature(entry.source, entry.target)),
  )
  const newEdges = current.filter(
    (entry) => !baselineSignatures.has(edgeSignature(entry.source, entry.target)),
  )
  const staleEdges = (baseline.internalEdges ?? []).filter(
    (entry) => !currentSignatures.has(edgeSignature(entry.source, entry.target)),
  )
  return { newEdges, staleEdges }
}

function writeBaseline(repoRoot, baselinePath = BASELINE_PATH) {
  const graph = buildImportGraph(repoRoot)
  const internalEdges = findInternalEdges(graph)
  const leaks = findClientServerLeaks(repoRoot, graph)
  const baseline = {
    version: 1,
    description:
      'V1-PERF-02 boundary ratchet baseline: every cross-domain value-import edge whose ' +
      'target is internal to its domain (see scripts/check-boundaries.mjs for the domain ' +
      'map and public-surface definition), pinned at candidate 76a47a3. The set may only ' +
      'shrink: regenerate deliberately with `node scripts/check-boundaries.mjs ' +
      '--write-baseline` in the same change that removes edges. Client->server-only ' +
      'direct imports are zero-tolerance and are not baselined.',
    internalEdges,
  }
  writeFileSync(join(repoRoot, baselinePath), JSON.stringify(baseline, null, 2) + '\n')
  console.log(
    `Wrote ${baselinePath}: ${internalEdges.length} internal edges, ` +
      `${leaks.length} direct client->server-only leaks.`,
  )
}

function main() {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  if (process.argv.includes('--write-baseline')) {
    writeBaseline(repoRoot)
    return
  }
  const graph = buildImportGraph(repoRoot)
  const current = findInternalEdges(graph)
  const baseline = loadBaseline(repoRoot)
  const { newEdges, staleEdges } = compareInternalEdges(current, baseline)
  const leaks = findClientServerLeaks(repoRoot, graph)
  const failures = []
  for (const entry of newEdges)
    failures.push(
      `NEW cross-domain internal edge: ${edgeSignature(entry.source, entry.target)} — ` +
        'import the target domain\u2019s public surface instead, or accept the edge ' +
        'deliberately via --write-baseline with a PERF review',
    )
  for (const entry of staleEdges)
    failures.push(
      `baseline internal edge no longer exists: ${edgeSignature(entry.source, entry.target)} — ` +
        'the reach was removed; shrink the baseline with --write-baseline in this same change',
    )
  for (const leak of leaks)
    failures.push(
      `client file imports server-only module: ${leak.file} imports ${leak.reason} ` +
        `via "${leak.specifier}" — move the shared code to a client-safe leaf module`,
    )
  if (failures.length) {
    console.error(`Boundary ratchet: FAIL (${failures.length} problem(s))`)
    for (const failure of failures) console.error(`  - ${failure}`)
    process.exit(1)
  }
  console.log('Boundary ratchet: PASS')
  console.log(`  - ${current.length} accepted cross-domain internal edges (baseline, shrink-only)`)
  console.log('  - 0 direct client -> server-only imports')
}

if (import.meta.url === `file://${process.argv[1]}`) main()
