import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  buildImportGraph,
  compareCycles,
  cycleSignature,
  findCyclicComponents,
  loadBaseline,
} from '../../scripts/check-import-cycles.mjs'

/**
 * RC4-14 (area #89, A07): import-cycle ratchet over ALL of src/.
 *
 * Extends the RC2-DEBT-12 layering test's graph (static value imports,
 * Tarjan SCC) from src/collections + src/modules to the whole tree and
 * ratchets the result against docs/rc4/import-cycle-baseline.json:
 * any NEW cycle fails, and a baseline cycle that disappears also fails
 * with instructions to shrink the baseline — the ratchet only tightens.
 * Regenerate deliberately with `npm run check:import-cycles -- --write-baseline`
 * (never automatically from this test) and write a real justification for
 * any new cluster.
 */

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const current = findCyclicComponents(buildImportGraph(repoRoot))
const baseline = loadBaseline(repoRoot)

describe('import-cycle ratchet (RC4-14)', () => {
  it('finds no import cycle beyond the justified baseline', () => {
    const { newCycles, unjustified } = compareCycles(current, baseline)
    expect(
      newCycles,
      `new import cycle(s) not in docs/rc4/import-cycle-baseline.json: ${newCycles
        .map(cycleSignature)
        .join('; ')}`,
    ).toEqual([])
    expect(
      unjustified,
      `baseline cycle(s) without a justification: ${unjustified
        .map((entry: { members: string[] }) => cycleSignature(entry.members))
        .join('; ')}`,
    ).toEqual([])
  })

  it('fails when a baseline cycle disappears, so the baseline must shrink with the fix', () => {
    const { staleCycles } = compareCycles(current, baseline)
    expect(
      staleCycles,
      `baseline cycle(s) no longer present: ${staleCycles
        .map((entry: { members: string[] }) => cycleSignature(entry.members))
        .join('; ')} — the cycle was broken (good); shrink the baseline in this same ` +
        'change via `npm run check:import-cycles -- --write-baseline`',
    ).toEqual([])
  })

  it('keeps the full-src graph free of any cycle touching src/collections/', () => {
    const crossing = current.filter((component: string[]) =>
      component.some((file) => file.startsWith('src/collections/')),
    )
    expect(crossing, `import cycle touching src/collections: ${JSON.stringify(crossing)}`).toEqual(
      [],
    )
  })
})
