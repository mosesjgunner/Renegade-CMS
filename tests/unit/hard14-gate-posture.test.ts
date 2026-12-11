import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * HARD-14 / HC-131 + HC-133 + HC-135: the hardening evidence map
 * and gate posture, pinned as tests so they cannot rot silently.
 *
 * HC-131: the coverage matrix names a test or receipt for every
 * plan area and every fault-matrix row, including the negative
 * assertion (what must NEVER happen). This test proves every named
 * file exists on this tree and every expected row is present —
 * a deleted or renamed test fails here, not at the final gate.
 *
 * HC-133: the gate classification manifest parses, keeps the PR
 * gate pointed at the canonical release verification, and carries
 * the RC-only receipts (fault suite, DR proof, restore rehearsal,
 * 72-hour soak) as mandatory.
 *
 * HC-135: no test runner retries. Vitest and Playwright run with
 * their default retry of zero; no config may raise it, CI has no
 * retry wrapper and no continue-on-error, and the release harness
 * configures no retries either. A flaky test is a finding, not a
 * rerun.
 */
const root = resolve(__dirname, '../..')
const read = (path: string) => readFileSync(resolve(root, path), 'utf8')

describe('HARD-14 coverage matrix (HC-131)', () => {
  const csv = read('docs/v1/hard/evidence/HARD-14/coverage-matrix.csv')
  const lines = csv.trim().split('\n')
  const rows = lines.slice(1).map((line) => {
    const parts = line.split(',')
    return {
      id: parts[0],
      scope: parts[1],
      gate: parts[4],
      evidence: parts[5].split(';').filter(Boolean),
      assertion: parts.slice(6).join(','),
    }
  })

  it('covers every plan area and every fault-matrix row exactly once', () => {
    const expected = [
      ...Array.from({ length: 14 }, (_, i) => `A${String(i + 1).padStart(2, '0')}`),
      ...Array.from({ length: 13 }, (_, i) => `F${String(i + 1).padStart(2, '0')}`),
    ]
    expect(rows.map((row) => row.id).sort()).toEqual(expected.sort())
  })

  it('every named evidence file exists and every row states its negative assertion', () => {
    for (const row of rows) {
      expect(['pr', 'rc', 'pr+rc'], `${row.id} gate`).toContain(row.gate)
      expect(row.evidence.length, `${row.id} evidence`).toBeGreaterThan(0)
      expect(row.assertion.length, `${row.id} negative assertion`).toBeGreaterThan(10)
      for (const file of row.evidence) {
        expect(existsSync(resolve(root, file)), `${row.id} -> ${file}`).toBe(true)
      }
    }
  })
})

describe('HARD-14 gate classification (HC-133)', () => {
  const manifest = JSON.parse(read('docs/v1/hard/hardening-gates.json')) as {
    prGate: { command: string; entry: string; stages: string[] }
    rcOnly: {
      id: string
      entry: string
      mandatoryForRelease: boolean
      requiredDurationHours?: number
    }[]
  }

  it('keeps the PR gate on the canonical release verification with no drill stages', () => {
    expect(manifest.prGate.command).toBe('npm run verify:release')
    expect(existsSync(resolve(root, manifest.prGate.entry))).toBe(true)
    const stageText = manifest.prGate.stages.join(' ').toLowerCase()
    expect(stageText).not.toContain('fault')
    expect(stageText).not.toContain('soak')
    expect(stageText).not.toContain('drill')
  })

  it('carries the RC-only receipts as mandatory, entries on disk', () => {
    const ids = manifest.rcOnly.map((entry) => entry.id)
    expect(ids).toEqual(
      expect.arrayContaining(['fault-suite', 'dr-proof', 'restore-rehearsal', 'soak']),
    )
    for (const entry of manifest.rcOnly) {
      expect(entry.mandatoryForRelease).toBe(true)
      expect(existsSync(resolve(root, entry.entry)), entry.id).toBe(true)
    }
    const soak = manifest.rcOnly.find((entry) => entry.id === 'soak')
    expect(soak?.requiredDurationHours).toBe(72)
  })
})

describe('HARD-14 no-retry posture (HC-135)', () => {
  const surfaces: [string, string][] = [
    ['vitest.config.ts', read('vitest.config.ts')],
    ['playwright.config.ts', read('playwright.config.ts')],
    ['playwright.visual.config.ts', read('playwright.visual.config.ts')],
    ['.github/workflows/ci.yml', read('.github/workflows/ci.yml')],
    ['src/scripts/verify-release.ts', read('src/scripts/verify-release.ts')],
    ['scripts/verify-clean-clone.mjs', read('scripts/verify-clean-clone.mjs')],
  ]

  it('no runner or harness configures a positive retry count', () => {
    for (const [name, text] of surfaces) {
      expect(text, name).not.toMatch(/retr(?:y|ies)\s*[:=]\s*[1-9]/)
    }
  })

  it('CI never continues on error and never wraps steps in a retry action', () => {
    const ci = read('.github/workflows/ci.yml')
    expect(ci).not.toMatch(/continue-on-error:\s*true/)
    expect(ci).not.toMatch(/retry/i)
  })
})
