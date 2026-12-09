import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  compareInternalEdges,
  edgeSignature,
  findClientServerLeaks,
  findInternalEdges,
  loadBaseline,
} from '../../scripts/check-boundaries.mjs'
import { buildImportGraph } from '../../scripts/check-import-cycles.mjs'

/**
 * V1-PERF-02: architectural-boundary ratchet.
 *
 * Companion to the RC4-14 import-cycle ratchet (cycle enforcement lives
 * there and is not duplicated here). This gate ratchets two rules from
 * docs/v1/perf/evidence/PERF-02/BOUNDARY-RULES.md against
 * docs/v1/perf/boundary-baseline.json:
 *   - cross-domain internal edges may only shrink (a new edge fails; a
 *     disappeared edge fails until the baseline is shrunk deliberately in
 *     the same change);
 *   - 'use client' files must not directly import server-only modules
 *     (zero tolerance; @payloadcms/ui is client-safe, not a violation).
 * Regenerate the baseline deliberately with
 * `npm run check:boundaries -- --write-baseline` (never from this test).
 */

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const graph = buildImportGraph(repoRoot)
const current = findInternalEdges(graph)
const baseline = loadBaseline(repoRoot)

describe('boundary ratchet (V1-PERF-02)', () => {
  it('finds no cross-domain internal edge beyond the baseline', () => {
    const { newEdges } = compareInternalEdges(current, baseline)
    expect(
      newEdges,
      `new cross-domain internal edge(s) not in docs/v1/perf/boundary-baseline.json: ${newEdges
        .map((entry: { source: string; target: string }) =>
          edgeSignature(entry.source, entry.target),
        )
        .join('; ')}`,
    ).toEqual([])
  })

  it('fails when a baseline internal edge disappears, so the baseline must shrink with the fix', () => {
    const { staleEdges } = compareInternalEdges(current, baseline)
    expect(
      staleEdges,
      `baseline internal edge(s) no longer present: ${staleEdges
        .map((entry: { source: string; target: string }) =>
          edgeSignature(entry.source, entry.target),
        )
        .join('; ')} — the reach was removed (good); shrink the baseline in this same ` +
        'change via `npm run check:boundaries -- --write-baseline`',
    ).toEqual([])
  })

  it('keeps every use client file free of direct server-only imports', () => {
    const leaks = findClientServerLeaks(repoRoot, graph)
    expect(
      leaks,
      `client file(s) importing server-only modules: ${leaks
        .map(
          (leak: { file: string; specifier: string; reason: string | null }) =>
            `${leak.file} -> "${leak.specifier}" (${leak.reason})`,
        )
        .join('; ')}`,
    ).toEqual([])
  })
})
