import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * HARD-14 / HC-143: SBOM license completeness gate.
 *
 * HARD-13's sweep found the SBOM's license surface incomplete in
 * exactly one way on this lockfile: a small number of components
 * declare neither `license` nor `licenses` in their package
 * metadata, so any license record built from metadata alone drops
 * them silently. This gate makes completeness a durable fact:
 *
 * - every non-root, non-link package in package-lock.json either
 *   declares a license in its metadata, or is covered by a curated
 *   override in scripts/sbom-license-overrides.json whose evidence
 *   is the LICENSE file the published package ships;
 * - every override must still be needed (the lockfile entry exists
 *   at that exact version and still declares no license) — a stale
 *   or unneeded override fails, so the record cannot drift into
 *   decoration.
 */
const repoRoot = resolve(__dirname, '../..')

type LockEntry = {
  version?: string
  license?: unknown
  licenses?: unknown
  link?: boolean
}

type Override = { name: string; version: string; license: string; evidence: string }

const lockfile = JSON.parse(readFileSync(join(repoRoot, 'package-lock.json'), 'utf8')) as {
  packages: Record<string, LockEntry>
}
const overridesDoc = JSON.parse(
  readFileSync(join(repoRoot, 'scripts/sbom-license-overrides.json'), 'utf8'),
) as { overrides: Override[] }

function packageNameFromPath(path: string): string {
  const marker = 'node_modules/'
  const index = path.lastIndexOf(marker)
  return index === -1 ? path : path.slice(index + marker.length)
}

const entries = Object.entries(lockfile.packages).filter(
  ([key, entry]) => key !== '' && entry.link !== true,
)

describe('HARD-14 SBOM license completeness (HC-143)', () => {
  it('every locked component declares a license or carries a curated override', () => {
    const uncovered: string[] = []
    for (const [path, entry] of entries) {
      if (entry.license != null || entry.licenses != null) continue
      const name = packageNameFromPath(path)
      const covered = overridesDoc.overrides.some(
        (override) => override.name === name && override.version === entry.version,
      )
      if (!covered) uncovered.push(`${name}@${entry.version ?? '?'}`)
    }
    expect(uncovered).toEqual([])
  })

  it('every override is still needed and names a real lockfile entry', () => {
    for (const override of overridesDoc.overrides) {
      const match = entries.find(
        ([path, entry]) =>
          packageNameFromPath(path) === override.name && entry.version === override.version,
      )
      expect(
        match,
        `override ${override.name}@${override.version} matches no lockfile entry`,
      ).toBeDefined()
      expect(
        match?.[1].license == null && match?.[1].licenses == null,
        `override ${override.name}@${override.version} is unneeded: metadata now declares a license`,
      ).toBe(true)
      expect(override.license.length).toBeGreaterThan(0)
      expect(override.evidence.length).toBeGreaterThan(0)
    }
  })
})
