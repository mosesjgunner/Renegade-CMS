import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  comparePrivilegedCalls,
  loadBaseline,
  scanPrivilegedCalls,
  summarize,
} from '../../scripts/scan-privileged-calls.mjs'

/**
 * RC4-14 (area #89): privileged-call ratchet — "no new undocumented
 * privileged calls". Re-runs the scan from scripts/scan-privileged-calls.mjs
 * (occurrence counts per file under src/ for overrideAccess: true,
 * payload.db., process.env reads, and admin route files) and compares it
 * with docs/rc4/privileged-call-baseline.json. Fails on any new file in a
 * class, any count above baseline, and any baseline entry without a
 * justification. Decreases do NOT fail: they are printed as ratchet-down
 * candidates so the baseline can be shrunk deliberately. Regenerate with
 * `npm run check:privileged-calls -- --write-baseline` (never from here).
 */

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const current = scanPrivilegedCalls(repoRoot)
const baseline = loadBaseline(repoRoot)
const { newEntries, increases, decreases, unjustified } = comparePrivilegedCalls(current, baseline)

const describeEntry = (entry: { file: string; class: string; count: number }) =>
  `${entry.file} (${entry.class}: ${entry.count})`

describe('privileged-call ratchet (RC4-14)', () => {
  it('scans a non-empty inventory for every class', () => {
    const totals = summarize(current) as Record<string, { files: number; occurrences: number }>
    for (const className of ['overrideAccess', 'payloadDb', 'processEnv', 'adminRoute'])
      expect(totals[className]?.files, `${className} should have files`).toBeGreaterThan(0)
  })

  it('has no privileged call in a file the baseline does not document', () => {
    expect(
      newEntries,
      `new privileged-call file(s): ${newEntries.map(describeEntry).join('; ')} — ` +
        'justify and accept deliberately via `npm run check:privileged-calls -- --write-baseline`',
    ).toEqual([])
  })

  it('has no per-file count above the baseline', () => {
    expect(
      increases,
      `privileged-call count(s) above baseline: ${increases
        .map(
          (entry: { file: string; class: string; count: number; baseline: number }) =>
            `${entry.file} (${entry.class}: ${entry.baseline} -> ${entry.count})`,
        )
        .join('; ')}`,
    ).toEqual([])
  })

  it('has a justification on every baseline entry', () => {
    expect(
      unjustified,
      `baseline entr(ies) without a justification: ${unjustified.map(describeEntry).join('; ')}`,
    ).toEqual([])
  })

  it('reports decreases as ratchet-down candidates without failing', () => {
    if (decreases.length)
      console.log(
        `Ratchet-down candidates (counts below baseline; shrink the baseline deliberately):\n` +
          decreases
            .map(
              (entry: { file: string; class: string; count: number; baseline: number }) =>
                `  - ${entry.file} (${entry.class}): ${entry.baseline} -> ${entry.count}`,
            )
            .join('\n'),
      )
    expect(Array.isArray(decreases)).toBe(true)
  })
})
